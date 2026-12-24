import test from 'node:test'
import assert from 'node:assert/strict'
import { RELEASE_NOTES } from '../src/lib/releaseNotes'
import { APP_VERSION } from '../src/lib/version'

test('latest release note matches APP_VERSION', () => {
  assert.ok(RELEASE_NOTES.length > 0, 'RELEASE_NOTES should not be empty')
  assert.equal(RELEASE_NOTES[0].version, APP_VERSION)
  assert.equal(RELEASE_NOTES[0].version, 'v5.4')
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

test('v5.4 release notes cover long-lived invite links, branded emails, full-screen video, and highlights doc', () => {
  const latest = RELEASE_NOTES[0]
  assert.equal(latest.version, 'v5.4')
  const joined = latest.changes.join(' ').toLowerCase()
  assert.match(joined, /30 days/)
  assert.match(joined, /invite_link_ttl_days/)
  assert.match(joined, /company logo/)
  assert.match(joined, /full-screen/)
  assert.match(joined, /captain_lms_articles_and_highlights\.md/)
})

test('v5.3 release notes cover monitoring sender/CC/BCC, portal URL, course visibility, academy downloads, and typography', () => {
  const v53 = RELEASE_NOTES.find((r) => r.version === 'v5.3')
  assert.ok(v53, 'v5.3 release note should remain in history')
  const joined = v53.changes.join(' ').toLowerCase()
  assert.match(joined, /uae\.mis1@captainandcompany\.ae/)
  assert.match(joined, /cc.*bcc|bcc/)
  assert.match(joined, /https:\/\/lmscaptain\.netlify\.app\//)
  assert.match(joined, /course catalog|published courses/)
  assert.match(joined, /academy.*download|video download/)
  assert.match(joined, /rockwell extra bold/)
})

test('v5.2 release notes cover recent design, academy navigation, and Resend bulk-invite upgrades', () => {
  const v52 = RELEASE_NOTES.find((r) => r.version === 'v5.2')
  assert.ok(v52, 'v5.2 release note should remain in history')
  const joined = v52.changes.join(' ').toLowerCase()
  assert.match(joined, /obsidian|crimson|design refresh/)
  assert.match(joined, /academy tutorials/)
  assert.match(joined, /resend batch api|bulk employee csv import/)
  assert.match(joined, /onboarding@resend\.dev|auto-resolution/)
})
