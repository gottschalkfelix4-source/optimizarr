"""Queue-wide estimates based on wall time per second of video."""
import math
from collections import defaultdict
from statistics import median

from sqlalchemy import bindparam, select, update

from ..models import Job, JobState, MediaFile


def _resolution(width, height):
    return "uhd" if width > 2000 or height > 1080 else "hd" if width > 1024 or height > 576 else "sd"


def forecast(session, slots, *, rank=False):
    samples = defaultdict(list)
    history = session.execute(
        select(Job.started_at, Job.finished_at, MediaFile.duration, MediaFile.width, MediaFile.height)
        .join(MediaFile).where(Job.state == JobState.DONE.value, Job.started_at.is_not(None),
                               Job.finished_at > Job.started_at, MediaFile.duration > 0)
        .order_by(Job.finished_at.desc()).limit(200)
    )
    for start, end, duration, width, height in history:
        samples[_resolution(width, height)].append((end - start).total_seconds() / duration)
    rates = {key: median(values) for key, values in samples.items()}
    all_rates = [rate for values in samples.values() for rate in values]
    fallback = median(all_rates) if all_rates else 1.0

    active = session.execute(
        select(Job.id, Job.state, Job.input_size, Job.predicted_size, Job.progress,
               Job.eta_seconds, MediaFile.duration, MediaFile.width, MediaFile.height)
        .join(MediaFile).where(Job.state.in_(["queued", "running"]))
        .order_by(Job.priority, Job.created_at, Job.id)
    )
    running, waiting = [], []
    unknown = saving = unpriced = 0
    for job_id, state, size, predicted, progress, eta, duration, width, height in active:
        seconds = duration * rates.get(_resolution(width, height), fallback)
        if state == "running":
            seconds = eta if eta > 0 else seconds * max(0, 1 - progress)
            running.append(seconds)
        else:
            delta = size - predicted if predicted else 0
            saving += delta
            unpriced += int(not predicted)
            score = delta / seconds if seconds and predicted else -math.inf
            waiting.append((job_id, score, seconds))
        unknown += int(not seconds)

    if rank:
        waiting.sort(key=lambda job: job[1], reverse=True)
        if waiting:
            session.connection().execute(
                update(Job.__table__).where(Job.id == bindparam("job_id"), Job.state == "queued")
                .values(priority=bindparam("rank")),
                [{"job_id": item[0], "rank": i} for i, item in enumerate(waiting)],
            )
    # When concurrency was lowered, excess jobs finish before a slot opens.
    lanes = sorted(running + [0.0] * slots)[-slots:]
    for _, _, seconds in waiting:
        index = lanes.index(min(lanes))
        lanes[index] += seconds
    return {"seconds": None if unknown else math.ceil(max(lanes)), "samples": len(all_rates),
            "saving": saving, "unpriced": unpriced, "queued": len(waiting)}
