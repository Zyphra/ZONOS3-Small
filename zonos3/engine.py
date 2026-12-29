"""Engine: replicas, continuous-batching scheduler, prefix cache, codec and frontend threads, library API.

Threads (plan step 11): the caller (or the server's event loop) submits requests; per replica one LM thread (prefill,
decode steps, sampling, program callbacks) and one codec thread (streaming decode of emitted frames); one frontend
thread serialising audio encodes. Each thread issues its GPU work on its own CUDA stream.
"""

from __future__ import annotations

import collections
import concurrent.futures
import contextlib
import ctypes
import dataclasses
import gc
import hashlib
import itertools
import logging
import math
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import torch

from . import program as prog
from . import safetensors
from .config import FRAME_RATE, SAMPLE_RATE, SAMPLES_PER_FRAME, ModelConfig
from .hub import DEFAULT_REPO_ID, resolve_artifact
from .stream import Audio, Done, EngineError, EngineFailure, InvalidAudio, Overloaded, PromptTooLong, Stream, Text

log = logging.getLogger("zonos3.engine")

__all__ = [
    "Engine", "Voice", "Turn", "Stream", "FedStream", "Audio", "Text", "Done",
    "EngineError", "EngineFailure", "PromptTooLong", "Overloaded", "InvalidAudio",
]

MAX_REFERENCE_SECONDS = 240.0
MIN_REFERENCE_SECONDS = 1.0
TRANSCRIBE_WINDOW_SECONDS = 300.0
BACKPRESSURE_SECONDS = 30.0
BACKPRESSURE_EVENTS = 256
LEAD_SECONDS = 0.5
STREAM_SECONDS = 300.0                # default length budget of a streamed-TTS session
CONTINUE_CONTEXT_SECONDS = 8.0        # mirrored audio encoded after a clip to continue (see Engine.continue_audio)
CODEC_BUCKETS = (16, 8, 4, 2, 1)
STALL_SECONDS = 60.0                  # a worker thread without progress this long fails Engine.health
MAX_FAILED_PASSES = 20                # LM or codec passes failing in a row that make a replica broken


# ------------------------------------------------------------------------------------------------- public types
@dataclass
class Voice:
    """A speaker reference: codec codes (int16 [F, 10] @ 15 fps) or wave-encoder latents (float32 [F, D] @ 15 fps),
    and an optional transcript."""

    codes: torch.Tensor
    transcript: str | None = None

    @property
    def seconds(self) -> float:
        return self.codes.shape[0] / FRAME_RATE

    def save(self, path: str | Path) -> None:
        meta = {"transcript": self.transcript} if self.transcript is not None else {}
        t = self.codes.to(torch.float32) if self.codes.is_floating_point() else self.codes.to(torch.int16)
        safetensors.write(path, {"codes": t.contiguous()}, meta)

    @classmethod
    def load(cls, path: str | Path) -> "Voice":
        with safetensors.open(path) as f:
            return cls(f.read("codes"), f.metadata.get("transcript"))


@dataclass
class Turn:
    """A chat turn: role 'user' or 'assistant'; parts are strings or (wave, sample_rate) tuples (user only)."""

    role: str
    parts: list


class FedStream(Stream):
    """Stream of a streamed-TTS request; text is fed incrementally."""

    def __init__(self, request_id: str, on_cancel, on_feed):
        super().__init__(request_id, on_cancel)
        self._on_feed = on_feed

    def feed(self, text: str) -> None:
        self._on_feed(self, text, False)

    def end(self) -> None:
        self._on_feed(self, "", True)


# ------------------------------------------------------------------------------------------------- requests
@dataclass
class Request:
    stream: Stream
    tokens: torch.Tensor                    # i64 [N, 11] prompt rows
    ctx: list                               # prompt.CtxSeg list
    program: prog.Program
    sampling: Any                           # sampling.Sampling
    max_new_rows: int
    cache_cut: int | None = None            # prompt row count of the cacheable prefix
    cache_key: str | None = None
    audio: bool = True                      # the program emits audio (needs a codec slot)
    arrival: float = field(default_factory=time.monotonic)


@dataclass
class Active:
    req: Request
    slot: int
    codec_slot: int | None
    uniforms: Any
    cursor: int = 0                         # prompt rows consumed
    override: torch.Tensor | None = None    # bf16 [G, D] reference rows (first LM device)
    override_rows: torch.Tensor | None = None  # i64 [G] prompt row of each reference row
    t_admit: float = 0.0
    t_first_audio: float | None = None
    frames_emitted: int = 0
    sampled: int = 0
    finished: str | None = None
    codec_done: bool = False

    @property
    def prompt_left(self) -> int:
        return int(self.req.tokens.shape[0]) - self.cursor

    @property
    def pending(self) -> int:
        return self.prompt_left + len(self.req.program.pending)

    @property
    def urgent(self) -> bool:
        return self.req.audio and self.t_first_audio is None


class _PrefixOnly(prog.Program):
    """Program of a prefill-only request (prefix-cache warm-up): nothing to sample."""

    @property
    def mode(self) -> prog.Mode:
        return prog.Mode.DONE

    finish_reason = "stop"


def _tensor_bytes(t: torch.Tensor) -> bytes:
    """Raw bytes of a CPU tensor (no numpy)."""
    t = t.detach().to("cpu").contiguous()
    return ctypes.string_at(t.data_ptr(), t.numel() * t.element_size()) if t.numel() else b""


def _mirror_tail(wave: torch.Tensor, n: int) -> torch.Tensor:
    """``n`` samples continuing ``wave`` [m] as its time-reversed tail (the whole clip reversed, repeated, if m < n)."""
    rev = wave.flip(0)
    return rev[:n] if rev.numel() >= n else rev.repeat(-(-n // rev.numel()))[:n]


def _key(tokens: torch.Tensor, ctx: Sequence) -> str:
    """Prefix-cache key: sha256 over the prompt rows and every reference's codes/latents and compression."""
    h = hashlib.sha256(_tensor_bytes(tokens.to(torch.int64)))
    for seg in ctx:
        h.update(f"{seg.row}:{seg.rows}:{seg.x}".encode())
        t = seg.codes.to(torch.float32) if seg.codes.is_floating_point() else seg.codes.to(torch.int16)
        h.update(_tensor_bytes(t))
    return h.hexdigest()


class PrefixCache:
    """LRU of LM snapshots keyed by the prompt prefix (rows + reference codes), bounded in bytes."""

    def __init__(self, max_bytes: int):
        self.max_bytes = max_bytes
        self.bytes = 0
        self.items: collections.OrderedDict[str, Any] = collections.OrderedDict()
        self.hits = 0
        self.misses = 0

    def get(self, key: str):
        snap = self.items.get(key)
        if snap is None:
            self.misses += 1
            return None
        self.items.move_to_end(key)
        self.hits += 1
        return snap

    def put(self, key: str, snap) -> None:
        if key in self.items or snap.nbytes > self.max_bytes:
            return
        self.items[key] = snap
        self.bytes += snap.nbytes
        while self.bytes > self.max_bytes:
            _, old = self.items.popitem(last=False)
            self.bytes -= old.nbytes


# ------------------------------------------------------------------------------------------------- replica
class Replica:
    """One LM (one GPU in q8, two in bf16) with its codec slots and threads."""

    def __init__(self, engine: "Engine", index: int, lm, codec, prefix_cache_bytes: int):
        self.engine = engine
        self.index = index
        self.lm = lm
        self.codec = codec
        self.cache = PrefixCache(prefix_cache_bytes)
        self.queue: collections.deque[Request] = collections.deque()
        self.active: dict[int, Active] = {}
        self.committed: dict[int, int] = {}      # slot -> K/V pages promised at admission (prompt + max new rows)
        self.free_slots = list(range(lm.slots - 1, -1, -1))
        self.cond = threading.Condition()
        self.cancelled: list[Stream] = []
        self.codec_queue: collections.deque = collections.deque()
        self.codec_cond = threading.Condition()
        self.codec_frames: dict[int, list[torch.Tensor]] = {}     # slot -> pending frame chunks
        self.running = True
        self.warm = False
        self.step_times: collections.deque = collections.deque(maxlen=512)
        self.rows_prefill = 0
        self.rows_decode = 0
        self._rr = itertools.count()
        self.lm_thread = threading.Thread(target=self._lm_main, name=f"zonos3-lm{index}", daemon=True)
        self.codec_thread = threading.Thread(target=self._codec_main, name=f"zonos3-codec{index}", daemon=True)
        self.started = threading.Event()       # set once the LM thread holds its CUDA handles
        self.start_error: BaseException | None = None
        # liveness, read by Engine.health: each loop stamps its beat on every pass (every 50 ms when idle)
        self.lm_beat = self.codec_beat = time.monotonic()
        self.broken: str | None = None  # why this replica can serve nothing any more; see _check_broken

    def start(self) -> None:
        self.lm_beat = self.codec_beat = time.monotonic()
        self.lm_thread.start()
        self.codec_thread.start()
        self.started.wait()
        if self.start_error is not None:
            raise self.start_error

    def stop(self) -> None:
        with self.cond:
            self.running = False
            self.cond.notify_all()
        with self.codec_cond:
            self.codec_cond.notify_all()
        self.lm_thread.join(timeout=30)
        self.codec_thread.join(timeout=30)
        self.codec.close()

    @property
    def load(self) -> int:
        return len(self.active) + len(self.queue)

    # --------------------------------------------------------------------------------------- submission
    def submit(self, req: Request) -> None:
        with self.cond:
            if self.broken is None:
                self.queue.append(req)
                self.cond.notify_all()
                return
        req.stream._fail(EngineFailure(f"replica unavailable: {self.broken}"))

    def cancel(self, stream: Stream) -> None:
        with self.cond:
            self.cancelled.append(stream)
            self.cond.notify_all()

    def notify(self) -> None:
        with self.cond:
            self.cond.notify_all()

    # --------------------------------------------------------------------------------------- LM thread
    def _lm_main(self) -> None:
        torch.cuda.set_device(self.lm.first.device)
        with contextlib.ExitStack() as ctx:
            for dev in dict.fromkeys(s.device for s in self.lm.segments):  # one stream per LM device
                ctx.enter_context(torch.cuda.stream(torch.cuda.Stream(dev)))
            ctx.enter_context(torch.inference_mode())
            try:
                self._warm_thread()
            except BaseException as exc:
                self.start_error = exc
                return
            finally:
                self.started.set()
            failures = 0
            while True:
                with self.cond:
                    while self.running and (
                        not self._has_work()
                        or (
                            len(self.active) == 1
                            and not self.queue
                            and not self.cancelled
                            and next(iter(self.active.values())).frames_emitted > 0
                            and next(iter(self.active.values())).t_first_audio is None
                            and not next(iter(self.active.values())).finished
                        )
                    ):
                        self.lm_beat = time.monotonic()
                        self.cond.wait(timeout=0.02)
                    if not self.running:
                        return
                self.lm_beat = time.monotonic()
                if self.broken is not None:  # the codec thread found the device unusable
                    return self._abandon()
                try:
                    self._iteration()
                    failures = 0
                except Exception as exc:  # a bug in one iteration fails the streams involved, not the server
                    log.exception("LM iteration failed")
                    failures += 1
                    self._check_broken((s.device for s in self.lm.segments), exc, failures)
                    if self.broken is not None:
                        return self._abandon()
                    for a in list(self.active.values()):
                        self._finish(a, None, error=exc)
                    time.sleep(0.1)  # a failing pass is retried at most 10 times a second

    def _check_broken(self, devices, exc: Exception, failures: int) -> None:
        """After a failed pass: the replica is broken when a device cannot run a trivial op any more (a sticky CUDA
        error such as an illegal address or a device-side assert, after which every request would fail too) or when
        ``MAX_FAILED_PASSES`` passes failed in a row."""
        reason = None
        try:
            for dev in dict.fromkeys(devices):
                torch.ones(1, device=dev).sum().item()
        except Exception as probe:
            reason = f"device unusable: {str(probe).splitlines()[0]}"
        if reason is None and failures >= MAX_FAILED_PASSES:
            reason = f"{failures} passes in a row failed, the last with: {exc}"
        if reason is not None and self.broken is None:
            self.broken = reason
            log.critical("replica broken", extra={"replica": self.index, "reason": reason})

    def _abandon(self) -> None:
        """Fail every active and queued request of a broken replica without touching its devices; ``submit`` fails
        new ones. ``Engine.health`` reports the replica, so a supervisor replaces the process."""
        err = EngineFailure(f"replica unavailable: {self.broken}")
        with self.cond:
            queued, self.queue = list(self.queue), collections.deque()
        for a in list(self.active.values()):
            if not a.finished:
                a.finished = "error"
                a.req.stream._fail(err)
        for r in queued:
            r.stream._fail(err)

    def _has_work(self) -> bool:
        if self.cancelled or (self.queue and self.free_slots):
            return True
        return any(self._runnable(a) for a in self.active.values())

    def _warm_thread(self) -> None:
        """Run the reference-row path (the LM thread's only cuBLAS user) once before serving. cuBLAS handles are per
        thread and created on first use; created later, after encodes left the allocator caching the free memory, the
        first admission failed with CUBLAS_STATUS_ALLOC_FAILED."""
        from .refcomp import refcomp_rows

        dev = self.lm.first.device
        cfg = self.engine.cfg
        if self.engine.has_wave_encoder:
            dummy = torch.zeros(4, cfg.refcomp_latent_dim, dtype=torch.float32)
        else:
            dummy = torch.zeros(4, cfg.n_codebooks, dtype=torch.int16)
        refcomp_rows(self.engine.refcomp_weights[dev], [(dummy, cfg.refcomp_x_tts), (dummy, cfg.x_user)],
                     cfg, dev, rope=self.lm.first.rope)
        torch.cuda.current_stream(dev).synchronize()

    def _runnable(self, a: Active) -> bool:
        if a.finished:
            return False
        if self._backpressured(a):
            return False
        mode = a.req.program.mode
        if a.prompt_left > 0 or a.pending > 1 or mode == prog.Mode.DONE:
            return True
        return a.pending == 1 and mode in (prog.Mode.AUDIO, prog.Mode.TEXT)

    def _backpressured(self, a: Active) -> bool:
        s = a.req.stream
        return s.undelivered_seconds > BACKPRESSURE_SECONDS or s.undelivered_events > BACKPRESSURE_EVENTS

    def _iteration(self) -> None:
        self._handle_cancellations()
        self._admit()
        self._prefill_phase()
        self._decode_phase()
        for a in list(self.active.values()):
            if not a.finished and a.prompt_left == 0 and a.req.program.mode == prog.Mode.DONE:
                self._finish(a, getattr(a.req.program, "finish_reason", None) or "stop")

    def _handle_cancellations(self) -> None:
        with self.cond:
            cancelled, self.cancelled = self.cancelled, []
            queued = [r for r in self.queue if r.stream in cancelled]
            for r in queued:
                self.queue.remove(r)
        for r in queued:
            r.stream._put(Done("cancelled", {}))
        for a in list(self.active.values()):
            if a.req.stream in cancelled and not a.finished:
                self._finish(a, "cancelled")

    def _admit(self) -> None:
        lm = self.lm
        while self.free_slots:
            with self.cond:
                if not self.queue:
                    return
                req = self.queue[0]
                need_pages = -(-(int(req.tokens.shape[0]) + req.max_new_rows) // 128)
                if sum(self.committed.values()) + need_pages > lm.kv_pages:
                    return
                codec_slot = None
                if req.audio:
                    codec_slot = self.codec.acquire()
                    if codec_slot is None:
                        return
                self.queue.popleft()
            slot = self.free_slots.pop()
            self.committed[slot] = need_pages
            a = Active(req=req, slot=slot, codec_slot=codec_slot, uniforms=self.engine._uniforms(req.sampling),
                       t_admit=time.monotonic())
            self.active[slot] = a
            if codec_slot is not None:
                with self.codec_cond:           # the codec thread iterates codec_frames under this lock
                    self.codec_frames[codec_slot] = []
            try:
                self._prepare(a)
            except Exception as exc:
                log.exception("admission failed")
                self._finish(a, None, error=exc)

    def _prepare(self, a: Active) -> None:
        req = a.req
        if req.cache_key is not None:
            snap = self.cache.get(req.cache_key)
            if snap is not None:
                self.lm.restore(a.slot, snap)
                a.cursor = req.cache_cut
        if req.ctx:
            from .refcomp import refcomp_rows

            segs = [s for s in req.ctx if s.row + s.rows > a.cursor]
            if segs:
                dev = self.lm.first.device
                rows = refcomp_rows(self.engine.refcomp_weights[dev], [(s.codes, s.x) for s in segs],
                                    self.engine.cfg, dev, rope=self.lm.first.rope)
                idx = torch.cat([torch.arange(s.row, s.row + s.rows) for s in segs])
                a.override, a.override_rows = rows, idx

    # --------------------------------------------------------------------------------------- prefill
    def _prefill_phase(self) -> None:
        from .lm import PrefillItem

        lm = self.lm
        cands = [a for a in self.active.values()
                 if not a.finished and not self._backpressured(a) and (a.prompt_left > 0 or a.pending > 1)]
        if not cands:
            return
        urgent = [a for a in cands if a.urgent]
        if urgent:
            order = urgent
        else:  # round-robin: rotate the start among the candidates
            k = next(self._rr) % len(cands)
            order = cands[k:] + cands[:k]
        budget = lm.max_prefill_rows
        items, takers = [], []
        for a in order:
            if budget <= 0:
                break
            k = min(a.pending, budget)
            if not self._room(a, k):
                continue
            if a.req.cache_cut is not None and a.cursor < a.req.cache_cut:
                k = min(k, a.req.cache_cut - a.cursor)
            rows, ov, ov_rows = self._take_rows(a, k)
            items.append(PrefillItem(slot=a.slot, tokens=rows, override=ov, override_rows=ov_rows))
            takers.append(a)
            budget -= k
        # sampling wanted for streams whose rows are all consumed after this call
        for it, a in zip(items, takers):
            it.want = a.pending == 0 and a.req.program.mode in (prog.Mode.AUDIO, prog.Mode.TEXT)
        t0 = time.monotonic()
        hidden_rows = lm.prefill(items)
        self.rows_prefill += sum(int(it.tokens.shape[0]) for it in items)
        self.engine.metrics.add_rows("prefill", sum(int(it.tokens.shape[0]) for it in items))
        del t0
        for a in takers:
            if a.req.cache_key is not None and a.cursor == a.req.cache_cut and a.req.cache_key not in self.cache.items:
                self.cache.put(a.req.cache_key, lm.snapshot(a.slot))
        wanted = [a for it, a in zip(items, takers) if it.want]
        if wanted:
            self._sample(wanted, hidden_rows)

    def _take_rows(self, a: Active, k: int):
        """Next ``k`` input rows of ``a`` (prompt rows first, then program rows) with reference overrides."""
        parts = []
        ov = ov_rows = None
        n_prompt = min(k, a.prompt_left)
        if n_prompt:
            lo, hi = a.cursor, a.cursor + n_prompt
            parts.append(a.req.tokens[lo:hi])
            if a.override_rows is not None:
                m = (a.override_rows >= lo) & (a.override_rows < hi)
                if bool(m.any()):
                    ov = a.override[m.to(a.override.device)]
                    ov_rows = a.override_rows[m] - lo
            a.cursor = hi
        for _ in range(k - n_prompt):
            parts.append(a.req.program.pending.popleft().view(1, -1))
        return torch.cat(parts).to(torch.int64), ov, ov_rows

    # --------------------------------------------------------------------------------------- decode
    def _decode_phase(self) -> None:
        lm = self.lm
        runnable = [a for a in self.active.values()
                    if not a.finished and not self._backpressured(a) and a.prompt_left == 0 and a.pending == 1
                    and a.req.program.mode in (prog.Mode.AUDIO, prog.Mode.TEXT) and self._room(a, 1)]
        if not runnable:
            return
        now = time.monotonic()
        urgent = [a for a in runnable if a.urgent]
        batch = runnable
        if urgent:
            others = [a for a in self.active.values() if a.req.audio and not a.urgent and not a.finished]
            if all(self._lead(a, now) >= LEAD_SECONDS for a in others):
                batch = urgent
        batch = batch[: lm.max_streams]
        tokens = torch.stack([self._take_rows(a, 1)[0][0] for a in batch])
        t0 = time.monotonic()
        lm.step_prepare([a.slot for a in batch], tokens)
        lm.step(len(batch))
        self.rows_decode += len(batch)
        self._sample(batch, list(range(len(batch))))
        self.step_times.append(time.monotonic() - t0)
        self.engine.metrics.observe_step(time.monotonic() - t0)
        self.engine.metrics.add_rows("decode", len(batch))

    def _room(self, a: Active, rows: int) -> bool:
        """Whether ``a`` stays within its committed K/V pages after ``rows`` more rows; otherwise it ends ("length")."""
        if self.lm.length[a.slot] + rows <= self.committed.get(a.slot, 0) * 128:
            return True
        self._finish(a, "length")
        return False

    def _lead(self, a: Active, now: float) -> float:
        if a.t_first_audio is None:
            return 0.0
        return a.frames_emitted / FRAME_RATE - (now - a.t_first_audio)

    # --------------------------------------------------------------------------------------- sampling
    def _sample(self, streams: list[Active], hidden_rows: list[int]) -> None:
        from .lm import AUDIO, TEXT, HeadRow

        groups = {AUDIO: [], TEXT: []}
        for a, r in zip(streams, hidden_rows):
            kind = AUDIO if a.req.program.mode == prog.Mode.AUDIO else TEXT
            groups[kind].append((a, r))
        for kind, members in groups.items():
            if not members:
                continue
            rows = []
            for a, _ in members:
                draws = a.uniforms.next()
                if kind == AUDIO:
                    force, allow = a.req.program.audio_controls()
                    rows.append(HeadRow(a.slot, a.req.sampling, draws, force.tolist(), allow.tolist()))
                else:
                    mask, force = a.req.program.text_controls()
                    rows.append(HeadRow(a.slot, a.req.sampling, draws, int(force), mask=mask))
            ids = self.lm.heads.sample(kind, [r for _, r in members], rows)
            for (a, _), row in zip(members, ids):
                a.sampled += 1
                if kind == AUDIO:
                    events = a.req.program.on_audio(row)
                else:
                    events = a.req.program.on_text(int(row[0]))
                self._dispatch(a, events)

    def _dispatch(self, a: Active, events: list) -> None:
        for ev in events:
            if isinstance(ev, prog.Frames):
                a.frames_emitted += int(ev.codes.shape[0])
                with self.codec_cond:
                    self.codec_frames[a.codec_slot].append(ev.codes)
                    self.codec_cond.notify_all()
            elif isinstance(ev, prog.TextDelta):
                if ev.text:
                    a.req.stream._put(Text(ev.text))
            elif isinstance(ev, prog.Finished):
                self._finish(a, ev.reason)

    # --------------------------------------------------------------------------------------- finishing
    def _finish(self, a: Active, reason: str | None, error: BaseException | None = None) -> None:
        if a.finished:
            return
        a.finished = reason or "error"
        usage = {"input_tokens": int(a.req.tokens.shape[0]), "output_tokens": a.sampled,
                 "total_tokens": int(a.req.tokens.shape[0]) + a.sampled}
        self.lm.release(a.slot)
        self.committed.pop(a.slot, None)
        self.active.pop(a.slot, None)
        self.free_slots.append(a.slot)
        if a.codec_slot is not None and error is None and reason != "cancelled":
            with self.codec_cond:
                self.codec_queue.append((a, usage))
                self.codec_cond.notify_all()
            return
        if a.codec_slot is not None:
            with self.codec_cond:
                self.codec_frames.pop(a.codec_slot, None)
                self.codec.release(a.codec_slot)
        if error is not None:
            a.req.stream._fail(error if isinstance(error, EngineError) else EngineFailure(str(error)))
        else:
            a.req.stream._put(Done(reason, usage))

    # --------------------------------------------------------------------------------------- codec thread
    def _codec_main(self) -> None:
        dev = self.codec.device
        torch.cuda.set_device(dev)
        stream = torch.cuda.Stream(dev)
        slot_owner: dict[int, Active] = {}
        with torch.cuda.stream(stream), torch.inference_mode():
            failures = 0
            while True:
                with self.codec_cond:
                    while self.running and not self._codec_work():
                        self.codec_beat = time.monotonic()
                        self.codec_cond.wait(timeout=0.05)
                    if not self.running:
                        return
                    work = {s: chunks for s, chunks in self.codec_frames.items() if chunks}
                    finishing = list(self.codec_queue)
                    self.codec_queue.clear()
                self.codec_beat = time.monotonic()
                for a in list(self.active.values()) + [f[0] for f in finishing]:
                    if a.codec_slot is not None:
                        slot_owner[a.codec_slot] = a
                try:
                    self._codec_pass(work, slot_owner)
                    for a, usage in finishing:
                        self._codec_finish(a, usage)
                    failures = 0
                except Exception as exc:
                    log.exception("codec pass failed")
                    failures += 1
                    self._check_broken([self.codec.device], exc, failures)
                    for a, usage in finishing:
                        a.req.stream._fail(EngineFailure(str(exc)))
                    if self.broken is not None:
                        return self.notify()  # the LM thread abandons the remaining requests
                    time.sleep(0.1)
                self.notify()

    def _codec_work(self) -> bool:
        return bool(self.codec_queue) or any(self.codec_frames.values())

    def _codec_pass(self, work: dict[int, list], owners: dict[int, Active]) -> None:
        """Decode the largest bucket of frames each stream holds, grouped by bucket size."""
        by_bucket: dict[int, list[tuple[int, torch.Tensor]]] = collections.defaultdict(list)
        for slot, chunks in work.items():
            with self.codec_cond:
                frames = torch.cat(chunks) if len(chunks) > 1 else chunks[0]
                n = int(frames.shape[0])
                f = next(b for b in CODEC_BUCKETS if b <= n)
                self.codec_frames[slot] = [frames[f:]] if n > f else []
            by_bucket[f].append((slot, frames[:f]))
        for f, members in by_bucket.items():
            slots = [s for s, _ in members]
            codes = torch.stack([c.t() for _, c in members]).to(torch.int64)  # [B, 10, F]
            valid = torch.full((len(members),), f, dtype=torch.int32)
            pcms = self.codec.push(slots, codes, valid)
            for slot, pcm in zip(slots, pcms):
                a = owners.get(slot)
                if a is not None:
                    self._deliver(a, pcm)

    def _codec_finish(self, a: Active, usage: dict) -> None:
        # drain remaining frames first
        while True:
            with self.codec_cond:
                chunks = self.codec_frames.get(a.codec_slot, [])
                if not chunks:
                    break
            self._codec_pass({a.codec_slot: chunks}, {a.codec_slot: a})
        tail = self.codec.finish(a.codec_slot)
        if tail is not None and tail.numel():
            self._deliver(a, tail)
        with self.codec_cond:
            self.codec_frames.pop(a.codec_slot, None)
        self.codec.release(a.codec_slot)
        a.req.stream._put(Done(a.finished, usage))

    def _deliver(self, a: Active, pcm: torch.Tensor) -> None:
        if not pcm.numel():
            return
        if a.t_first_audio is None:
            a.t_first_audio = time.monotonic()
            a.req.stream.ttfa = a.t_first_audio - a.req.arrival

        a.req.stream._put(Audio(pcm.float().cpu()))


# ------------------------------------------------------------------------------------------------- metrics hook
class NullMetrics:
    """The metrics sink interface (``zonos3.server.metrics.Metrics`` implements it)."""

    def observe_step(self, seconds: float) -> None: ...
    def add_rows(self, kind: str, n: int) -> None: ...


# ------------------------------------------------------------------------------------------------- engine
class Engine:
    """Library entry point. Construct with ``Engine.load``."""

    def __init__(self):
        self.replicas: list[Replica] = []
        self.metrics: Any = NullMetrics()
        self.max_queue = 64
        self.cfg: ModelConfig | None = None
        self.refcomp_weights: dict = {}
        self.encoder = None
        self.wave_encoder = None
        self.tokenizer = None
        self.voices: dict[str, Voice] = {}
        self._encode_cache: collections.OrderedDict[str, torch.Tensor] = collections.OrderedDict()
        self._context_cache: collections.OrderedDict[str, torch.Tensor] = collections.OrderedDict()
        self._frontend_lock = threading.Lock()
        self._frontend_device = None
        self._frontend_stream = None
        self._frontend: concurrent.futures.ThreadPoolExecutor | None = None
        self._frontend_busy: float | None = None  # start of the encode the frontend thread is running
        self._ids = itertools.count()
        self._closed = False
        self.audio_defaults = None
        self.text_defaults = None

    # ------------------------------------------------------------------------------------------- loading
    @classmethod
    def load(cls, artifact: str | Path = DEFAULT_REPO_ID, *, devices: Sequence[int] = (0,), precision: str = "q8",
             revision: str | None = None, max_streams: int = 16, kv_pages: int = 1024, max_queue: int = 64,
             prefix_cache_bytes: int = 8 << 30, frontend_device: int | None = None, codec_device: int | None = None,
             encoder_graphs: bool = False, warmup: bool = True, metrics: Any = None) -> "Engine":
        from .codec.stream import CodecStreams
        from .lm import LM
        from .sampling import AUDIO_DEFAULT, TEXT_DEFAULT
        from .tokenizer import SuperBPE
        import json

        artifact = resolve_artifact(artifact, precision=precision, revision=revision)
        eng = cls()
        meta = json.loads((artifact / "config.json").read_text())
        eng.cfg = ModelConfig.from_params(meta["model"])
        eng.meta = meta
        if eng.cfg.wave_encoder and not (artifact / eng.cfg.wave_encoder).is_file():
            raise FileNotFoundError(
                f"{artifact}: config.json specifies wave_encoder {eng.cfg.wave_encoder!r}, which is missing"
            )
        eng.max_queue = max_queue
        if metrics is not None:
            eng.metrics = metrics
        eng.tokenizer = SuperBPE.load(artifact / "tokenizer.json")
        eng.audio_defaults = AUDIO_DEFAULT
        eng.text_defaults = TEXT_DEFAULT
        per = 1 if precision in ("q8", "nvfp4") else 2
        if len(devices) % per:
            raise ValueError(f"{precision} replicas need {per} device(s) each; got {list(devices)}")
        groups = [list(devices[i:i + per]) for i in range(0, len(devices), per)]
        check_memory(memory_plan(artifact, eng.cfg, precision, groups, max_streams, kv_pages, codec_device,
                                 frontend_device if frontend_device is not None else devices[0], encoder_graphs))
        for i, group in enumerate(groups):
            lm = LM.load(artifact, group, precision, max_streams=max_streams, kv_pages=kv_pages)
            dev = torch.device("cuda", codec_device if codec_device is not None else group[-1])
            codec = CodecStreams(artifact, dev, max_slots=max_streams)
            with safetensors.open(artifact / "refcomp.safetensors") as f:
                eng.refcomp_weights[lm.first.device] = {k: f.read(k).to(lm.first.device) for k in f.keys()}
            eng.replicas.append(Replica(eng, i, lm, codec, prefix_cache_bytes))
        eng._frontend_device = torch.device("cuda", frontend_device if frontend_device is not None else devices[0])
        eng._frontend_stream = torch.cuda.Stream(eng._frontend_device)
        eng._frontend = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="zonos3-frontend")
        eng._artifact = artifact
        eng._encoder_graphs = encoder_graphs
        if warmup:
            eng.warmup()
        for r in eng.replicas:
            r.start()
        safetensors.close_readers()  # every weight is read: no idle reader threads in a snapshot or at exit
        return eng

    def warmup(self) -> None:
        """Compile/load every kernel variant and capture all graphs before serving (``/health`` turns 200 after)."""
        from .lm import PrefillItem

        cfg = self.cfg
        for r in self.replicas:
            lm = r.lm
            with torch.cuda.device(lm.first.device), torch.inference_mode():
                # eager prefill paths: skinny/dot-product sizes and tensor-core/grouped-prefill sizes, with a reference row
                for n in (3, 40, 80):
                    rows = torch.full((n, cfg.n_codebooks + 1), cfg.audio_pad_id, dtype=torch.long)
                    rows[:, cfg.n_codebooks] = cfg.text_pad
                    ov = torch.zeros(1, cfg.dim, dtype=torch.bfloat16, device=lm.first.device)
                    lm.prefill([PrefillItem(0, rows, ov, torch.tensor([1]), want=True)])
                    lm.release(0)
                lm.capture()
                lm.heads.capture()
            with torch.cuda.device(r.codec.device), torch.inference_mode():
                r.codec.capture_all()
        self._warm_encoder()
        for r in self.replicas:
            r.warm = True

    @property
    def ready(self) -> bool:
        return bool(self.replicas) and all(r.warm for r in self.replicas)

    def health(self) -> str | None:
        """Why this engine can no longer serve, or None: a device hit an unrecoverable CUDA error, or a worker thread
        exited or made no progress for ``STALL_SECONDS``. Meaningful once ``load`` has returned."""
        now = time.monotonic()
        for r in self.replicas:
            if r.broken is not None:
                return f"replica {r.index}: {r.broken}"
            for name, thread, beat in (("LM", r.lm_thread, r.lm_beat), ("codec", r.codec_thread, r.codec_beat)):
                if not thread.is_alive():
                    return f"replica {r.index}: {name} thread exited"
                if now - beat > STALL_SECONDS:
                    return f"replica {r.index}: {name} thread made no progress for {now - beat:.0f} s"
        busy = self._frontend_busy
        if busy is not None and now - busy > STALL_SECONDS:
            return f"frontend encode running for {now - busy:.0f} s"
        return None

    def close(self) -> None:
        """Stop the replicas and release their GPU memory (also when other objects still hold this engine, e.g. the
        route closures of a server app)."""
        if self._closed:
            return
        self._closed = True
        for r in self.replicas:
            r.stop()
        with self._frontend_lock:
            self.replicas, self.encoder, self.wave_encoder, self.refcomp_weights = [], None, None, {}
        if self._frontend is not None:
            self._frontend.shutdown(wait=True)
        gc.collect()                # the LM and its heads reference each other
        torch.cuda.empty_cache()

    # ------------------------------------------------------------------------------------------- frontend
    @property
    def has_wave_encoder(self) -> bool:
        return bool(self.cfg and self.cfg.wave_encoder)

    def _encoder(self):
        if self.encoder is None:
            from .codec.codec_encoder import Encoder

            self.encoder = Encoder.from_artifact(self._artifact, self._frontend_device, graphs=self._encoder_graphs)
        return self.encoder

    def _wave_encoder(self):
        if self.wave_encoder is None:
            from .wave_encoder import load_wave_encoder

            self.wave_encoder = load_wave_encoder(self._artifact / self.cfg.wave_encoder, self._frontend_device)
        return self.wave_encoder

    def _on_frontend(self, fn):
        """``fn()`` on the frontend thread and stream. Every encode runs there, whatever thread calls: its cuBLAS/cuDNN
        handles and cuFFT plans are the ones warmup created, not new ones per caller thread (the server calls from a
        thread pool), which cost time and fail to allocate once the device memory is held by the allocator."""

        def run():
            self._frontend_busy = time.monotonic()
            try:
                with torch.cuda.device(self._frontend_device), torch.cuda.stream(self._frontend_stream), \
                        torch.inference_mode():
                    return fn()
            finally:
                self._frontend_busy = None

        return self._frontend.submit(run).result()

    def _warm_encoder(self) -> None:
        """One eager pass per lane length bucket: the first pass of a new shape costs ~100 ms (cuDNN plans)."""
        from .codec.codec_encoder import ENCODE_GRAPH_BUCKET_FRAMES, LANE_FRAMES

        dev = self._frontend_device

        def warm():
            enc = self._encoder()
            for frames in (*range(ENCODE_GRAPH_BUCKET_FRAMES, LANE_FRAMES, ENCODE_GRAPH_BUCKET_FRAMES), LANE_FRAMES):
                enc.encode(torch.randn(frames * SAMPLE_RATE // FRAME_RATE, device=dev) * 0.01)
            if self.has_wave_encoder:
                self._wave_encoder().encode(torch.zeros(SAMPLE_RATE, device=dev))
            torch.cuda.synchronize(dev)

        with self._frontend_lock:
            self._on_frontend(warm)

    def encode(self, wave: torch.Tensor, sample_rate: int) -> torch.Tensor:
        """Codec codes int16 [F, 10] of a waveform (any rate, mono or [channels, n])."""
        from .audio import resample

        wave = torch.as_tensor(wave, dtype=torch.float32)
        if wave.dim() == 2:
            wave = wave.mean(0)
        key = hashlib.sha256(_tensor_bytes(wave) + int(sample_rate).to_bytes(4, "little")).hexdigest()
        with self._frontend_lock:
            if self._closed:
                raise EngineError("engine is closed")
            codes = self._encode_cache.get(key)
            if codes is not None:
                self._encode_cache.move_to_end(key)
                return codes
            dev = self._frontend_device
            codes = self._on_frontend(lambda: self._encoder().encode(
                resample(wave.to(dev, non_blocking=True), sample_rate, SAMPLE_RATE)).cpu())
            self._encode_cache[key] = codes
            while len(self._encode_cache) > 64:
                self._encode_cache.popitem(last=False)
            return codes

    def encode_context(self, wave: torch.Tensor, sample_rate: int) -> torch.Tensor:
        """Context representation of a waveform: wave-encoder latents float32 [F, D] when the checkpoint carries a
        wave encoder, else ZAC-1 codec codes int16 [F, 10]."""
        if not self.has_wave_encoder:
            return self.encode(wave, sample_rate)
        from .audio import resample

        wave = torch.as_tensor(wave, dtype=torch.float32)
        if wave.dim() == 2:
            wave = wave.mean(0)
        key = hashlib.sha256(_tensor_bytes(wave) + int(sample_rate).to_bytes(4, "little")).hexdigest()
        with self._frontend_lock:
            if self._closed:
                raise EngineError("engine is closed")
            latents = self._context_cache.get(key)
            if latents is not None:
                self._context_cache.move_to_end(key)
                return latents
            dev = self._frontend_device
            latents = self._on_frontend(lambda: self._wave_encoder().encode(
                resample(wave.to(dev, non_blocking=True), sample_rate, SAMPLE_RATE)))
            self._context_cache[key] = latents
            while len(self._context_cache) > 64:
                self._context_cache.popitem(last=False)
            return latents

    def voice(self, wave: torch.Tensor, sample_rate: int, transcript: str | None = None) -> Voice:
        wave = torch.as_tensor(wave, dtype=torch.float32)
        seconds = wave.shape[-1] / sample_rate
        if seconds < MIN_REFERENCE_SECONDS:
            raise InvalidAudio(f"reference audio is {seconds:.2f} s; at least {MIN_REFERENCE_SECONDS} s needed")
        if seconds > MAX_REFERENCE_SECONDS:
            wave = wave[..., : int(MAX_REFERENCE_SECONDS * sample_rate)]
        return Voice(self.encode_context(wave, sample_rate), transcript)

    def register_voice(self, name: str, voice: Voice) -> None:
        """Keep ``voice`` under ``name`` and prefill + snapshot its TTS reference prefixes (plain and streamed) on
        every replica, so the first request with it hits the prefix cache. Blocks until done."""
        from . import prompt

        self.voices[name] = voice
        streams = []
        for build in (lambda: prompt.tts(self.tokenizer, "", voices=(voice,), x_tts=self.cfg.refcomp_x_tts),
                      lambda: prompt.tts_stream(self.tokenizer, voices=(voice,), x_tts=self.cfg.refcomp_x_tts)):
            ops, _, cut = build()
            for r in self.replicas:
                streams.append(self._prefix_only(ops[:cut], r))
        for s in streams:
            for _ in s:
                pass

    def unregister_voice(self, name: str) -> None:
        self.voices.pop(name, None)

    def _prefix_only(self, ops, replica: "Replica") -> Stream:
        """A request that only prefills ``ops`` and stores the snapshot in ``replica``'s prefix cache."""
        from . import prompt

        rows = prompt.build_rows(ops)
        n = int(rows.tokens.shape[0])
        req = Request(stream=self._new_stream(), tokens=rows.tokens, ctx=rows.ctx, program=_PrefixOnly(),
                      sampling=self.audio_defaults, max_new_rows=0, cache_cut=n, cache_key=_key(rows.tokens, rows.ctx),
                      audio=False)
        replica.submit(req)
        return req.stream

    # ------------------------------------------------------------------------------------------- requests
    def _new_stream(self, cls=Stream, **kw) -> Stream:
        rid = f"req-{next(self._ids)}-{uuid.uuid4().hex[:8]}"
        s = cls(rid, self._cancel, **kw)
        s.created = time.monotonic()
        return s

    def _cancel(self, stream: Stream) -> None:
        for r in self.replicas:
            r.cancel(stream)

    @staticmethod
    def _sampling(sampling, default):
        """``sampling`` (None, a ``Sampling`` or a dict of the fields to override) applied over ``default``."""
        if sampling is None:
            return default
        if isinstance(sampling, dict):
            return dataclasses.replace(default, **{k: v for k, v in sampling.items() if v is not None})
        return sampling

    def _uniforms(self, sampling):
        from .sampling import Uniforms

        return Uniforms(sampling.seed)

    def _dispatch(self, req: Request) -> Stream:
        if self._closed:
            raise EngineError("engine is closed")
        if sum(len(r.queue) for r in self.replicas) >= self.max_queue:
            raise Overloaded("request queue is full")
        n = int(req.tokens.shape[0])
        if n + 1 > self.cfg.max_seqlen:
            raise PromptTooLong(f"prompt has {n} rows; the model accepts {self.cfg.max_seqlen}")
        req.max_new_rows = min(req.max_new_rows, self.cfg.max_seqlen - n)
        replica = min(self.replicas, key=lambda r: r.load)
        req.stream._replica = replica
        replica.submit(req)
        return req.stream

    def _request(self, ops, program, sampling, *, audio: bool, max_new_rows: int, cut: int = 0,
                 stream: Stream | None = None) -> Stream:
        from . import prompt

        try:
            rows = prompt.build_rows(ops)
        except prompt.PromptTooLong as exc:
            raise PromptTooLong(str(exc)) from None
        stream = stream or self._new_stream()
        key = None
        cut_rows = None
        if cut:
            prefix = prompt.build_rows(ops[:cut])
            cut_rows = int(prefix.tokens.shape[0])
            if 0 < cut_rows <= int(rows.tokens.shape[0]):
                key = _key(prefix.tokens, prefix.ctx)
            else:
                cut_rows = None
        req = Request(stream=stream, tokens=rows.tokens, ctx=rows.ctx, program=program, sampling=sampling,
                      max_new_rows=max_new_rows, cache_cut=cut_rows, cache_key=key, audio=audio)
        return self._dispatch(req)

    def _voices(self, voices) -> list[Voice]:
        out = []
        for v in voices:
            if isinstance(v, str):
                if v not in self.voices:
                    raise EngineError(f"unknown voice {v!r}")
                v = self.voices[v]
            out.append(v)
        return out

    @staticmethod
    def _request_text(language: str | None) -> Callable[[str], str]:
        """How request text is prepared for the model: its tags in the trained spelling (``tags.normalize``:
        ``[laughs]`` -> ``[Laughter]``, markup removed), then with `language` its spoken form (``textnorm``), and
        without pause tags shorter than any trained pause (``prompt.drop_short_pauses``)."""
        from . import prompt, tags, textnorm

        code = textnorm.language_code(language)
        if code is None:
            return lambda t: prompt.drop_short_pauses(tags.normalize(t))
        return lambda t: prompt.drop_short_pauses(textnorm.normalize(tags.normalize(t), code))

    def speak(self, text: str, *, voices=(), instructions: str | None = None, pauses: bool = False,
              history=(), sampling=None, max_seconds: float | None = None, language: str | None = None) -> Stream:
        """Speech for `text`. Tags are respelled as trained (``[laughs]`` -> ``[Laughter]``); with `language` (a code
        such as ``"de"`` or a name such as ``"German"``) the text and the history turns are then normalized to their
        spoken form ("$5" -> "five dollars"). A quotation mark enclosing the text is dropped."""
        from . import prompt

        prepare = self._request_text(language)
        text = prompt.drop_enclosing_quote(prepare(text))
        if not text:
            raise ValueError("the input has no text to speak once markup is removed")
        history = [dataclasses.replace(h, text=prepare(h.text)) for h in history]
        max_frames = (math.ceil(max_seconds * FRAME_RATE) if max_seconds is not None
                      else prog.chunk_max_frames(text))
        ops, program, cut = prompt.tts(self.tokenizer, text, voices=self._voices(voices), instructions=instructions,
                                       pauses=pauses, history=history, max_frames=max_frames,
                                       x_tts=self.cfg.refcomp_x_tts)
        return self._request(ops, program, self._sampling(sampling, self.audio_defaults), audio=True,
                             max_new_rows=program.max_rows, cut=cut)

    def speak_stream(self, *, voices=(), instructions: str | None = None, speaker: int | None = None,
                     pauses: bool = False, sampling=None, max_seconds: float | None = None,
                     language: str | None = None) -> FedStream:
        """Streamed speech for text fed with ``.feed()``; each chunk is prepared as the text of `speak`. With `pauses`
        the fed ``[pause:x]`` tags are the only long pauses (pause mode)."""
        from . import prompt

        ops, program, cut = prompt.tts_stream(self.tokenizer, voices=self._voices(voices),
                                              instructions=instructions, speaker=speaker, pauses=pauses,
                                              normalize=self._request_text(language), x_tts=self.cfg.refcomp_x_tts)
        stream = self._new_stream(FedStream, on_feed=self._feed)
        stream._program = program
        # audio rows plus the text rows and flushes of the chunks (one session can exceed this: it then ends "length")
        max_rows = math.ceil((max_seconds or STREAM_SECONDS) * FRAME_RATE * 1.25)
        self._request(ops, program, self._sampling(sampling, self.audio_defaults), audio=True, max_new_rows=max_rows, cut=cut,
                      stream=stream)
        return stream

    def _feed(self, stream: FedStream, text: str, end: bool) -> None:
        program, replica = stream._program, stream._replica
        with replica.cond:
            if end:
                program.end()
            else:
                program.feed(text)
            replica.cond.notify_all()

    def transcribe(self, wave, sample_rate: int, *, instructions: Sequence[str] = (), context: str | None = None,
                   speaker_labels: bool = False, pauses: bool = False, sampling=None,
                   max_tokens: int | None = None) -> Stream:
        """Transcript of `wave`. `speaker_labels` and `pauses` exclude each other (``ValueError``); `instructions` and
        the most recent words of `context` share 256 tokens. Over 300 s, transcribed in windows."""
        from . import prompt

        wave = torch.as_tensor(wave, dtype=torch.float32)
        if wave.dim() == 2:
            wave = wave.mean(0)
        seconds = wave.shape[-1] / sample_rate
        if seconds > TRANSCRIBE_WINDOW_SECONDS:
            prompt.asr_instructions(self.tokenizer, instructions, speaker_labels, None, pauses)  # fail before any window
            return self._transcribe_long(wave, sample_rate, instructions, speaker_labels, context, pauses, sampling,
                                         max_tokens)
        instr = prompt.asr_instructions(self.tokenizer, instructions, speaker_labels, context, pauses)
        codes = self.encode_context(wave, sample_rate)
        mt = max_tokens or int(64 + 12 * seconds)
        ops, program, _ = prompt.asr(self.tokenizer, codes, instructions=instr, pauses=pauses, max_tokens=mt,
                                     x_user=self.cfg.x_user)
        return self._request(ops, program, self._sampling(sampling, self.text_defaults), audio=False, max_new_rows=mt)

    def translate(self, wave, sample_rate: int, *, language: str = "English", sampling=None,
                  max_tokens: int | None = None) -> Stream:
        from . import prompt

        wave = torch.as_tensor(wave, dtype=torch.float32)
        seconds = wave.shape[-1] / sample_rate
        codes = self.encode_context(wave, sample_rate)
        mt = max_tokens or int(64 + 12 * seconds)
        ops, program, _ = prompt.translate(self.tokenizer, codes, language, max_tokens=mt, x_user=self.cfg.x_user)
        return self._request(ops, program, self._sampling(sampling, self.text_defaults), audio=False, max_new_rows=mt)

    def chat(self, turns: Sequence[Turn], *, task: str = "chat", system: str | None = None, sampling=None,
             max_tokens: int = 1024) -> Stream:
        """Text reply to `turns`; `system` is a system prompt (task ``"chat"`` only)."""
        from . import prompt

        enc = []
        for t in turns:
            parts = []
            for p in t.parts:
                if isinstance(p, str):
                    parts.append(p)
                else:
                    wave, sr = p
                    parts.append(self.encode_context(torch.as_tensor(wave, dtype=torch.float32), sr))
            enc.append(prompt.ChatTurn(t.role, tuple(parts)))
        ops, program, _ = prompt.chat(self.tokenizer, enc, task=task, max_tokens=max_tokens, system=system,
                                      x_user=self.cfg.x_user)
        return self._request(ops, program, self._sampling(sampling, self.text_defaults), audio=False, max_new_rows=max_tokens)

    def generate_audio(self, prompt_text: str, *, sampling=None, max_seconds: float = 30.0) -> Stream:
        from . import prompt

        max_frames = math.ceil(max_seconds * FRAME_RATE)
        ops, program, _ = prompt.generate(self.tokenizer, prompt_text, max_frames=max_frames)
        return self._request(ops, program, self._sampling(sampling, self.audio_defaults), audio=True, max_new_rows=max_frames + 10)

    def continue_audio(self, wave, sample_rate: int, *, sampling=None, max_seconds: float = 30.0) -> Stream:
        """Raw audio continuation of a clip; the stream holds only the new audio.

        The codec encoder is not causal: a clip encoded as it is ends in codes that sound finished (the encoder sees
        silence after the last sample), and the model then ends the span at once. The clip is therefore encoded with
        ``CONTINUE_CONTEXT_SECONDS`` of its own tail mirrored after it, and only its whole frames are kept."""
        from . import prompt

        wave = torch.as_tensor(wave, dtype=torch.float32)
        if wave.dim() == 2:
            wave = wave.mean(0)
        if wave.numel() == 0:
            raise InvalidAudio("empty audio")
        frames = max(math.ceil(wave.numel() * SAMPLE_RATE / sample_rate) // SAMPLES_PER_FRAME, 1)
        context = _mirror_tail(wave, round(CONTINUE_CONTEXT_SECONDS * sample_rate))
        codes = self.encode(torch.cat([wave, context]), sample_rate)[:frames]
        max_frames = math.ceil(max_seconds * FRAME_RATE)
        ops, program, _ = prompt.raw_audio(codes, max_frames=max_frames)
        return self._request(ops, program, self._sampling(sampling, self.audio_defaults), audio=True, max_new_rows=max_frames + 10)

    def complete_text(self, text: str, *, sampling=None, max_tokens: int = 256) -> Stream:
        from . import prompt

        ops, program, _ = prompt.raw_text(self.tokenizer, text, max_tokens=max_tokens)
        return self._request(ops, program, self._sampling(sampling, self.text_defaults), audio=False, max_new_rows=max_tokens)

    def run(self, ops, program, *, sampling=None, audio: bool | None = None, max_new_rows: int = 4096) -> Stream:
        is_audio = audio if audio is not None else not isinstance(program, prog.TextOnce)
        return self._request(ops, program, self._sampling(sampling, self.audio_defaults if is_audio else self.text_defaults),
                             audio=is_audio, max_new_rows=max_new_rows)

    # ------------------------------------------------------------------------------------------- long ASR
    def _transcribe_long(self, wave, sample_rate, instructions, speaker_labels, context, pauses, sampling,
                         max_tokens) -> Stream:
        outer = self._new_stream()
        windows = _split_windows(wave, sample_rate)

        def run() -> None:
            text_so_far = context or ""
            usage = {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
            try:
                for i, (a, b) in enumerate(windows):
                    if outer.cancelled:
                        outer._put(Done("cancelled", usage))
                        return
                    inner = self.transcribe(wave[a:b], sample_rate, instructions=instructions,
                                            speaker_labels=speaker_labels, context=text_so_far or None, pauses=pauses,
                                            sampling=sampling, max_tokens=max_tokens)
                    pieces = []
                    for ev in inner:
                        if isinstance(ev, Text):
                            pieces.append(ev.delta)
                            if i and len(pieces) == 1:
                                outer._put(Text(" "))
                            outer._put(ev)
                        elif isinstance(ev, Done):
                            for k in usage:
                                usage[k] += ev.usage.get(k, 0)
                    text_so_far = (text_so_far + " " + "".join(pieces)).strip()
                outer._put(Done("stop", usage))
            except BaseException as exc:  # noqa: BLE001 - forwarded to the consumer
                outer._fail(exc)

        threading.Thread(target=run, name="zonos3-long-asr", daemon=True).start()
        return outer

    # ------------------------------------------------------------------------------------------- stats
    def stats(self) -> dict:
        out: dict = {"replicas": [], "ready": self.ready}
        for r in self.replicas:
            st = list(r.step_times)
            out["replicas"].append({
                "active": len(r.active), "queued": len(r.queue), "warm": r.warm,
                "pages_free": r.lm.pages_free(), "rows_prefill": r.rows_prefill, "rows_decode": r.rows_decode,
                "step_ms_p50": 1000 * sorted(st)[len(st) // 2] if st else None,
                "prefix_cache": {"entries": len(r.cache.items), "bytes": r.cache.bytes, "hits": r.cache.hits,
                                 "misses": r.cache.misses},
            })
        out["active_streams"] = sum(x["active"] for x in out["replicas"])
        out["queue_depth"] = sum(x["queued"] for x in out["replicas"])
        devices = {d for r in self.replicas for d in [s.device for s in r.lm.segments] + [r.codec.device]}
        out["gpu_memory_bytes"] = {str(d): torch.cuda.memory_allocated(d) for d in devices}
        return out


GiB = 1 << 30
GRAPH_AND_PREFILL_WORKSPACE = 2 * GiB
CODEC_SLOT_BYTES = 111 << 20          # streaming decoder state per slot (CodecStreams, measured)
ENCODER_RUNTIME = 1 * GiB             # activations of an eager 20 s lane encode on top of the weights
ENCODER_GRAPHS = 3 * GiB              # captured encode graphs (CodecEncoder: 3.6 GiB reserved in total)


def memory_plan(artifact: Path, cfg: ModelConfig, precision: str, groups: list[list[int]], max_streams: int,
                kv_pages: int, codec_device: int | None, frontend_device: int,
                encoder_graphs: bool) -> dict[int, list[tuple[str, int]]]:
    """Itemised device-memory plan (bytes per device) of ``Engine.load``, computed from the artifact's file sizes."""
    size = lambda name: (artifact / name).stat().st_size  # noqa: E731
    plan: dict[int, list[tuple[str, int]]] = collections.defaultdict(list)
    n_gdn, n_attn = len(cfg.gdn_layers), len(cfg.attn_layers)
    hv, hd = cfg.gdn_v_heads, cfg.gdn_head_dim
    for group in groups:
        per = len(group)
        experts = size(f"lm_experts_{precision}.safetensors")
        dense = size("lm_dense.safetensors")
        for d in group:
            plan[d].append((f"LM experts ({precision}) 1/{per}", experts // per))
            plan[d].append((f"LM dense weights 1/{per}", dense // per))
            plan[d].append(("GDN state + conv ring", n_gdn * max_streams * (hv * hd * hd * 4 + 4 * cfg.gdn_conv_dim * 2)
                            // per))
            plan[d].append(("K/V pages", n_attn * kv_pages * 128 * cfg.n_kv_heads * cfg.head_dim * 2 * 2 // per))
            plan[d].append(("graphs + prefill workspace", GRAPH_AND_PREFILL_WORKSPACE))
        plan[group[0]].append(("reference encoder", size("refcomp.safetensors")))
        codec = codec_device if codec_device is not None else group[-1]
        plan[codec].append(("codec decoder", size("codec_decoder.safetensors")))
        plan[codec].append((f"codec slots x{max_streams}", max_streams * CODEC_SLOT_BYTES))
    plan[frontend_device].append(("codec encoder + teacher", size("codec_encoder.safetensors")
                                  + size("teacher.safetensors") + ENCODER_RUNTIME))
    if cfg.wave_encoder and (artifact / cfg.wave_encoder).is_file():
        plan[frontend_device].append(("wave encoder", size(cfg.wave_encoder)))
    if encoder_graphs:
        plan[frontend_device].append(("encoder graphs", ENCODER_GRAPHS))
    return dict(plan)


def check_memory(plan: dict[int, list[tuple[str, int]]]) -> None:
    """Raise ``EngineError`` with the itemised plan if a device lacks the memory."""
    short = []
    for d, items in sorted(plan.items()):
        free, _ = torch.cuda.mem_get_info(d)
        need = sum(b for _, b in items)
        if need > free:
            lines = "\n".join(f"    {b / GiB:7.2f} GiB  {name}" for name, b in items)
            short.append(f"cuda:{d}: needs {need / GiB:.2f} GiB, {free / GiB:.2f} GiB free\n{lines}")
    if short:
        raise EngineError("not enough device memory for this configuration:\n" + "\n".join(short))


def _split_windows(wave: torch.Tensor, sr: int) -> list[tuple[int, int]]:
    """Windows of <= 300 s cut at the lowest-energy 0.5 s inside each window's last 30 s."""
    n = int(wave.shape[-1])
    win, tail, hop = int(TRANSCRIBE_WINDOW_SECONDS * sr), int(30 * sr), int(0.5 * sr)
    out, a = [], 0
    while n - a > win:
        lo = a + win - tail
        seg = wave[lo:a + win]
        k = seg.shape[0] // hop
        energy = seg[: k * hop].view(k, hop).pow(2).mean(1)
        cut = lo + int(energy.argmin()) * hop + hop // 2
        out.append((a, cut))
        a = cut
    out.append((a, n))
    return out

