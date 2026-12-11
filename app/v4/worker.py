"""Start an RQ worker with `python -m app.v4.worker`."""

from rq import Worker
from rq.serializers import JSONSerializer

from .config import Settings
from .service import Service


def execute_queued(job_id: str):
    service = Service(Settings.from_env())
    try:
        service.executor.run(job_id)
    finally:
        service.close()


def main():
    service = Service(Settings.from_env())
    try:
        if service.queue is None:
            raise SystemExit("Set REDIS_URL to start the V4 RQ worker")
        service.db.create_tables()
        service.jobs.recover_stale_jobs()
        service.dispatch()
        Worker([service.queue], connection=service.redis, serializer=JSONSerializer).work()
    finally:
        service.close()


if __name__ == "__main__":
    main()
