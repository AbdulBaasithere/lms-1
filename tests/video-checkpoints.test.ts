import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseTimestampToSeconds,
  formatTimestampSeconds,
  extractVideoCheckpoints,
  findDueCheckpoint,
  getCheckpointMarkerPct,
  isMissingTimestampColumnError,
} from '../src/lib/videoCheckpoints.ts'

describe('parseTimestampToSeconds', () => {
  it('returns null for blank, null, or undefined input', () => {
    assert.deepEqual(parseTimestampToSeconds(''), { seconds: null })
    assert.deepEqual(parseTimestampToSeconds('   '), { seconds: null })
    assert.deepEqual(parseTimestampToSeconds(null), { seconds: null })
    assert.deepEqual(parseTimestampToSeconds(undefined), { seconds: null })
  })

  it('parses numeric seconds and numeric strings', () => {
    assert.deepEqual(parseTimestampToSeconds(0), { seconds: 0 })
    assert.deepEqual(parseTimestampToSeconds(45.9), { seconds: 45 })
    assert.deepEqual(parseTimestampToSeconds('90'), { seconds: 90 })
    assert.deepEqual(parseTimestampToSeconds(' 12 '), { seconds: 12 })
  })

  it('parses MM:SS and HH:MM:SS formats', () => {
    assert.deepEqual(parseTimestampToSeconds('0:05'), { seconds: 5 })
    assert.deepEqual(parseTimestampToSeconds('1:30'), { seconds: 90 })
    assert.deepEqual(parseTimestampToSeconds('12:59'), { seconds: 779 })
    assert.deepEqual(parseTimestampToSeconds('01:02:03'), { seconds: 3723 })
    assert.deepEqual(parseTimestampToSeconds('2:00:00'), { seconds: 7200 })
  })

  it('rejects invalid formats, out-of-range components, and negative values', () => {
    assert.ok(parseTimestampToSeconds(-1).error)
    assert.ok(parseTimestampToSeconds(Number.NaN).error)
    assert.ok(parseTimestampToSeconds('1:60').error)
    assert.ok(parseTimestampToSeconds('1:60:00').error)
    assert.ok(parseTimestampToSeconds('1:00:75').error)
    assert.ok(parseTimestampToSeconds('1:2:3:4').error)
    assert.ok(parseTimestampToSeconds('abc').error)
    assert.ok(parseTimestampToSeconds('1:ab').error)
  })
})

describe('formatTimestampSeconds', () => {
  it('formats null, undefined, negative, and non-finite inputs as empty string', () => {
    assert.equal(formatTimestampSeconds(null), '')
    assert.equal(formatTimestampSeconds(undefined), '')
    assert.equal(formatTimestampSeconds(-5), '')
    assert.equal(formatTimestampSeconds(Number.NaN), '')
  })

  it('formats seconds as M:SS or H:MM:SS', () => {
    assert.equal(formatTimestampSeconds(0), '0:00')
    assert.equal(formatTimestampSeconds(5), '0:05')
    assert.equal(formatTimestampSeconds(90), '1:30')
    assert.equal(formatTimestampSeconds(3723), '1:02:03')
  })
})

describe('extractVideoCheckpoints', () => {
  it('filters out untimed, negative, and empty-option questions and sorts by timestamp then id', () => {
    const result = extractVideoCheckpoints([
      { id: 5, question: 'Bank only', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: null },
      { id: 4, question: 'No options', options: [], correct_index: 0, video_timestamp_seconds: 15 },
      { id: 3, question: 'Negative', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: -10 },
      { id: 2, question: 'Later', options: ['A', 'B'], correct_index: 1, video_timestamp_seconds: 120.8 },
      { id: 10, question: 'Tie second', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: 30 },
      { id: 1, question: 'Tie first', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: 30 },
    ])

    assert.deepEqual(
      result.map((c) => ({ id: c.id, ts: c.timestampSeconds })),
      [
        { id: 1, ts: 30 },
        { id: 10, ts: 30 },
        { id: 2, ts: 120 },
      ],
    )
  })
})

describe('findDueCheckpoint', () => {
  const checkpoints = extractVideoCheckpoints([
    { id: 1, question: 'First', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: 30 },
    { id: 2, question: 'Same time', options: ['A', 'B'], correct_index: 1, video_timestamp_seconds: 30 },
    { id: 3, question: 'Second', options: ['A', 'B'], correct_index: 0, video_timestamp_seconds: 90 },
  ])

  it('returns null before the first checkpoint timestamp', () => {
    assert.equal(findDueCheckpoint({ checkpoints, currentTime: 29.9, answeredIds: new Set() }), null)
  })

  it('returns due unanswered checkpoints sequentially, including ties at the same second', () => {
    assert.equal(findDueCheckpoint({ checkpoints, currentTime: 30, answeredIds: new Set() })?.id, 1)
    assert.equal(findDueCheckpoint({ checkpoints, currentTime: 30, answeredIds: new Set([1]) })?.id, 2)
    assert.equal(findDueCheckpoint({ checkpoints, currentTime: 45, answeredIds: new Set([1, 2]) }), null)
    assert.equal(findDueCheckpoint({ checkpoints, currentTime: 92, answeredIds: new Set([1, 2]) })?.id, 3)
  })

  it('skips all checkpoints when skipCompleted is true', () => {
    assert.equal(
      findDueCheckpoint({ checkpoints, currentTime: 100, answeredIds: new Set(), skipCompleted: true }),
      null,
    )
  })
})

describe('getCheckpointMarkerPct', () => {
  it('computes clamped percentages and rejects invalid durations or timestamps', () => {
    assert.equal(getCheckpointMarkerPct(30, 120), 25)
    assert.equal(getCheckpointMarkerPct(150, 120), 100)
    assert.equal(getCheckpointMarkerPct(0, 120), 0)
    assert.equal(getCheckpointMarkerPct(10, 0), null)
    assert.equal(getCheckpointMarkerPct(-1, 120), null)
  })
})

describe('isMissingTimestampColumnError', () => {
  it('matches Postgres and PostgREST errors for missing video_timestamp_seconds column', () => {
    assert.equal(
      isMissingTimestampColumnError({
        code: '42703',
        message: 'column quiz_questions.video_timestamp_seconds does not exist',
      }),
      true,
    )
    assert.equal(
      isMissingTimestampColumnError({
        code: 'PGRST204',
        message: "Could not find the 'video_timestamp_seconds' column of 'quiz_questions' in the schema cache",
      }),
      true,
    )
    assert.equal(
      isMissingTimestampColumnError({
        code: '42501',
        message: 'new row violates row-level security policy',
      }),
      false,
    )
    assert.equal(isMissingTimestampColumnError(null), false)
  })
})
