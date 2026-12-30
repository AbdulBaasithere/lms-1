import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_INVITE_MESSAGE_LENGTH,
  buildInviteEmailPayload,
  buildInviteMailtoHref,
  formatRoleDisplayLabel,
  normalizeInviteCustomMessage,
} from '../src/lib/resendBatch.ts'

describe('normalizeInviteCustomMessage', () => {
  it('trims whitespace, normalizes CRLF, returns empty string for blank values, and caps length', () => {
    assert.equal(normalizeInviteCustomMessage(undefined), '')
    assert.equal(normalizeInviteCustomMessage('   \n  '), '')
    assert.equal(normalizeInviteCustomMessage('  Line 1\r\nLine 2  '), 'Line 1\nLine 2')
    const longText = 'A'.repeat(MAX_INVITE_MESSAGE_LENGTH + 80)
    assert.equal(normalizeInviteCustomMessage(longText).length, MAX_INVITE_MESSAGE_LENGTH)
  })
})

describe('formatRoleDisplayLabel', () => {
  it('maps role slugs to professional display labels', () => {
    assert.equal(formatRoleDisplayLabel('employee'), 'Employee')
    assert.equal(formatRoleDisplayLabel('hr'), 'HR')
    assert.equal(formatRoleDisplayLabel('manager'), 'Manager')
    assert.equal(formatRoleDisplayLabel('admin'), 'Administrator')
  })
})

describe('buildInviteEmailPayload customMessage', () => {
  it('renders an escaped personal message callout with line breaks in HTML and plain text', () => {
    const email = buildInviteEmailPayload({
      from: 'Captain LMS <noreply@captainandcompany.ae>',
      organizationName: 'Captain LMS',
      to: 'hire@captainandcompany.ae',
      fullName: 'Amina Noor',
      department: 'Operations',
      role: 'manager',
      actionLink: 'https://lmscaptain.netlify.app/accept-invite?invite=tok_123',
      websiteUrl: 'https://lmscaptain.netlify.app',
      expiresNote: 'This invitation link is valid for 30 days.',
      customMessage: 'Welcome <team>!\nPlease finish onboarding by Friday.',
    })

    assert.ok(email.html.includes('Message from your administrator'))
    assert.ok(email.html.includes('Welcome &lt;team&gt;!<br />Please finish onboarding by Friday.'))
    assert.ok(!email.html.includes('<team>'))
    assert.ok(email.html.includes('Manager'))
    assert.ok(email.text.includes('Message from your administrator:'))
    assert.ok(email.text.includes('Welcome <team>!\nPlease finish onboarding by Friday.'))
    assert.ok(email.html.includes('30 days'))
  })

  it('omits the personal message callout when customMessage is empty', () => {
    const email = buildInviteEmailPayload({
      from: 'Captain LMS <noreply@captainandcompany.ae>',
      organizationName: 'Captain LMS',
      to: 'hire@captainandcompany.ae',
      fullName: 'Amina Noor',
      department: 'Operations',
      role: 'employee',
      actionLink: 'https://lmscaptain.netlify.app/accept-invite?invite=tok_123',
      customMessage: '   ',
    })

    assert.ok(!email.html.includes('Message from your administrator'))
    assert.ok(!email.text.includes('Message from your administrator:'))
  })
})

describe('buildInviteMailtoHref', () => {
  it('builds a properly encoded mailto draft containing invite details and link', () => {
    const href = buildInviteMailtoHref({
      to: 'amina@company.com',
      fullName: 'Amina Noor',
      organizationName: 'Captain LMS',
      department: 'Operations',
      role: 'hr',
      actionLink: 'https://lmscaptain.netlify.app/accept-invite?invite=tok_abc',
      customMessage: 'Glad to have you onboard!',
      expiresNote: 'Valid for 30 days.',
    })

    assert.ok(href.startsWith('mailto:amina%40company.com?subject='))
    const decoded = decodeURIComponent(href)
    assert.ok(decoded.includes("You're invited to Captain LMS"))
    assert.ok(decoded.includes('Hi Amina,'))
    assert.ok(decoded.includes('Role: HR'))
    assert.ok(decoded.includes('Glad to have you onboard!'))
    assert.ok(decoded.includes('https://lmscaptain.netlify.app/accept-invite?invite=tok_abc'))
    assert.ok(decoded.includes('Valid for 30 days.'))
  })
})
