"""Share server token buckets through Redis and keep local buckets in memory."""

import time
from threading import Lock

from redis.exceptions import RedisError, WatchError

PERIOD = 60


class RateLimiter:
    def __init__(self, redis=None):
        self.redis = redis
        self.buckets = {}
        self.lock = Lock()
        self.prune_at = 0.0

    def allow(self, key: str, limit: int) -> bool:
        if self.redis is not None:
            return self._redis_allow(f"v4:rate:{key}", limit)
        with self.lock:
            now = time.monotonic()
            if now >= self.prune_at:
                self.buckets = {
                    name: bucket for name, bucket in self.buckets.items() if now - bucket[1] < PERIOD
                }
                self.prune_at = now + PERIOD
            tokens, allowed = refill(self.buckets.get(key), limit, now)
            self.buckets[key] = (tokens, now)
            return allowed

    def _redis_allow(self, key: str, limit: int) -> bool:
        try:
            for _ in range(64):
                with self.redis.pipeline() as pipe:
                    try:
                        pipe.watch(key)
                        raw = pipe.get(key)
                        bucket = tuple(map(float, raw.split())) if raw else None
                        seconds, microseconds = pipe.time()
                        now = seconds + microseconds / 1_000_000
                        tokens, allowed = refill(bucket, limit, now)
                        pipe.multi()
                        pipe.set(key, f"{tokens} {now}", ex=PERIOD)
                        pipe.execute()
                        return allowed
                    except WatchError:
                        continue
        except RedisError:
            return False
        return False


def refill(bucket, limit, now):
    tokens, last = bucket if bucket else (limit, now)
    tokens = min(limit, tokens + max(0, now - last) * limit / PERIOD)
    allowed = tokens >= 1
    return tokens - int(allowed), allowed
