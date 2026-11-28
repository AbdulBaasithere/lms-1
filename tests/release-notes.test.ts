import test from 'node:test'
import assert from 'node:assert/strict'
import { RELEASE_NOTES } from '../src/lib/releaseNotes'
import { APP_VERSION } from '../src/lib/version'

test('latest release note matches APP_VERSION', () => {
  assert.ok(RELEASE_NOTES.length > 0, 'RELEASE_NOTES should not be empty')
  assert.equal(RELEASE_NOTES[0].version, APP_VERSION)
  assert.equal(RELEASE_NOTES[0].version, 'v5.2')
})

test('all release notes have unique versions, valid ISO dates, and non-empty changes', () => {
  const seen = new Set<string>()
  for (const note of RELEASE_NOTES) {
    assert.ok(!seen.has(note.version), `Duplicate release version: ${note.version}`)
    seen.add(note.version)
    assert.match(note.date, /^\d{4}-\d{2}-\d{2}$/, `Invalid date format for ${note.version}: ${note.date}`)
    assert.ok(note.title.trim().length > 0, `Empty title for ${note.version}`)
    assert.ok(note.changes.length > 0, `No changes listed for ${note.version}`)
    for (const change of note.changes) {
      assert.ok(change.trim().length > 0, `Blank change bullet in ${note.version}`)
    }
  }
})

test('v5.2 release notes cover recent design, academy navigation, and Resend bulk-invite upgrades', () => {
  const joined = RELEASE_NOTES[0].changes.join(' ').toLowerCase()
  assert.match(joined, /obsidian|crimson|design refresh/)
  assert.match(joined, /academy tutorials/)
  assert.match(joined, /resend batch api|bulk employee csv import/)
  assert.match(joined, /onboarding@resend\.dev|auto-resolution/)
})
