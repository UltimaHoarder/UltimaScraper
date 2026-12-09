"""Repeating job schedules: validation and the next fire time."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from ultima_scraper_backend.api.routes.job_schemas import JobScheduleRequest
from ultima_scraper_backend.api.routes.job_template_requests import (
    build_schedule_from_request,
)
from ultima_scraper_backend.job_system.models import JobSchedule

NOON = datetime(2026, 12, 9, 12, 0, tzinfo=UTC)


def test_interval_steps_from_the_previous_fire_and_skips_missed_ones():
    schedule = JobSchedule(interval_seconds=3600)
    previous = NOON - timedelta(hours=5, minutes=30)
    assert schedule.next_occurrence(previous, NOON) == NOON + timedelta(minutes=30)
    assert schedule.next_occurrence(NOON, NOON) == NOON + timedelta(hours=1)
    later = NOON + timedelta(minutes=10)
    assert schedule.next_occurrence(later, NOON) == later


def test_cron_fires_in_utc_strictly_after_now():
    schedule = JobSchedule(cron="0 3 * * *")
    assert schedule.next_occurrence(NOON, NOON) == datetime(2026, 12, 10, 3, 0, tzinfo=UTC)
    at_fire = datetime(2026, 12, 10, 3, 0, tzinfo=UTC)
    assert schedule.next_occurrence(at_fire, at_fire) == at_fire + timedelta(days=1)


def test_one_time_schedule_has_no_next_occurrence():
    assert not JobSchedule(scheduled_for=NOON.isoformat()).recurring
    assert JobSchedule().next_occurrence(NOON, NOON) is None


@pytest.mark.parametrize(
    ("schedule", "message"),
    [
        (JobSchedule(interval_seconds=299), "at most every 5 minutes"),
        (JobSchedule(interval_seconds=0), "at most every 5 minutes"),
        (JobSchedule(cron="*/2 * * * *"), "at most every 5 minutes"),
        # Two fires a minute apart once an hour are still too close.
        (JobSchedule(cron="0,1 * * * *"), "at most every 5 minutes"),
        (JobSchedule(cron="61 * * * *"), "Invalid cron expression"),
        (JobSchedule(interval_seconds=600, cron="0 * * * *"), "not both"),
    ],
)
def test_too_frequent_or_invalid_schedules_are_refused(schedule, message):
    with pytest.raises(ValueError, match=message):
        schedule.validate(NOON)


@pytest.mark.parametrize(
    "schedule",
    [JobSchedule(interval_seconds=300), JobSchedule(cron="*/5 * * * *"), JobSchedule(cron="0 3 * * 1")],
)
def test_schedules_at_or_above_the_minimum_are_accepted(schedule):
    schedule.validate(NOON)


def test_request_errors_are_bad_requests():
    with pytest.raises(HTTPException) as error:
        build_schedule_from_request(JobScheduleRequest(interval_seconds=60))
    assert error.value.status_code == 400
    assert "at most every 5 minutes" in error.value.detail


def test_request_cron_starts_at_its_next_fire():
    schedule = build_schedule_from_request(JobScheduleRequest(cron="0 3 * * *"))
    due = datetime.fromisoformat(schedule.scheduled_for)
    assert (due.hour, due.minute, due.tzinfo) == (3, 0, UTC)
    assert timedelta(0) < due - datetime.now(UTC) <= timedelta(days=1)
