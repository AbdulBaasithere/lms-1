<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { logActivity } from '@/lib/activity'
import {
  downloadCsvFile,
  parseEmployeeCsvDetailed,
  SAMPLE_EMPLOYEE_CSV,
  type CsvSkippedRow,
  type ParsedEmployeeRow,
} from '@/lib/csv'
import { loadDepartments } from '@/lib/departments'
import { useSort } from '@/composables/useSort'
import {
  manageEmployee,
  bulkInviteEmployees,
  fetchInviteServiceStatus,
  isActive,
  initialsOf,
  type InviteServiceStatus,
} from '@/lib/employees'
import {
  COMPANY_LOGO_PATH,
  MAX_INVITE_MESSAGE_LENGTH,
  buildInviteMailtoHref,
  formatRoleDisplayLabel,
  normalizeInviteCustomMessage,
} from '@/lib/resendBatch'
import type { Profile, Department } from '@/lib/database.types'

const auth = useAuthStore()
const employees = ref<Profile[]>([])
const today = new Date().toISOString().slice(0, 10)

const csvPreview = ref<ParsedEmployeeRow[]>([])
const csvSkipped = ref<CsvSkippedRow[]>([])
const csvError = ref('')
const csvInputRef = ref<HTMLInputElement | null>(null)
const importing = ref(false)
const retryingFailed = ref(false)
const importProgress = ref<{ done: number; total: number }>({ done: 0, total: 0 })
const importResults = ref<{ email: string; success: boolean; provider?: string; error?: string }[]>([])
const lastImportedRows = ref<ParsedEmployeeRow[]>([])
const inviteStatus = ref<InviteServiceStatus | null>(null)

const departments = ref<Department[]>([])
const showInactive = ref(false)
const showAddForm = ref(false)
const newName = ref('')
const newEmail = ref('')
const newDepartment = ref('General')
const newRole = ref('employee')
const inviteDeliveryMode = ref<'email' | 'manual'>('email')
const inviteCustomMessage = ref('')
const adding = ref(false)
const addError = ref('')
const inviteOutcome = ref<{
  fullName: string
  email: string
  department: string
  role: string
  emailSent: boolean
  inviteLink: string
  expiresNote: string
  customMessage: string
} | null>(null)
const linkCopied = ref(false)
const busyId = ref<string | null>(null)
const rowError = ref('')
let copyResetTimer: ReturnType<typeof setTimeout> | undefined

async function loadEmployees() {
  const { data } = await supabase.from('profiles').select('*').order('full_name')
  employees.value = data ?? []
}

onMounted(async () => {
  await Promise.all([
    loadEmployees(),
    loadDepartments().then((depts) => {
      departments.value = depts
    }),
    fetchInviteServiceStatus().then((status) => {
      inviteStatus.value = status
    }),
  ])
})

const visibleEmployees = computed(() => employees.value.filter((e) => showInactive.value || isActive(e)))
const { sorted: sortedEmployees, toggle, indicator, ariaSort } = useSort(visibleEmployees, {
  name: (e) => e.full_name,
  department: (e) => e.department,
  role: (e) => e.role,
  deadline: (e) => e.due_date,
  status: (e) => (isActive(e) ? 'Active' : 'Inactive'),
})
const inactiveCount = computed(() => employees.value.filter((e) => !isActive(e)).length)

const previewFirstName = computed(() => {
  const first = newName.value.trim().split(/\s+/)[0]
  return first || 'there'
})
const previewEmail = computed(() => newEmail.value.trim().toLowerCase() || 'name@company.com')
const previewRoleLabel = computed(() => formatRoleDisplayLabel(newRole.value))
const previewMessage = computed(() => normalizeInviteCustomMessage(inviteCustomMessage.value))
const isEmailFormatValid = computed(() => {
  const e = newEmail.value.trim()
  if (!e) return true
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)
})
const canSubmitAddEmployee = computed(
  () =>
    !adding.value &&
    newName.value.trim().length > 0 &&
    newEmail.value.trim().length > 0 &&
    isEmailFormatValid.value,
)
const manualMailtoHref = computed(() => {
  if (!inviteOutcome.value?.inviteLink) return ''
  return buildInviteMailtoHref({
    to: inviteOutcome.value.email,
    fullName: inviteOutcome.value.fullName,
    organizationName: 'Captain LMS',
    department: inviteOutcome.value.department,
    role: inviteOutcome.value.role,
    actionLink: inviteOutcome.value.inviteLink,
    customMessage: inviteOutcome.value.customMessage,
    expiresNote: inviteOutcome.value.expiresNote,
  })
})

function resetAddForm() {
  newName.value = ''
  newEmail.value = ''
  newRole.value = 'employee'
  inviteCustomMessage.value = ''
  addError.value = ''
}

function dismissInviteOutcome() {
  inviteOutcome.value = null
  linkCopied.value = false
}

async function copyInviteLink() {
  const link = inviteOutcome.value?.inviteLink
  if (!link) return
  try {
    await navigator.clipboard.writeText(link)
    linkCopied.value = true
    if (copyResetTimer) clearTimeout(copyResetTimer)
    copyResetTimer = setTimeout(() => {
      linkCopied.value = false
    }, 2200)
  } catch {
    addError.value = 'Could not copy automatically — select the link field and copy it manually.'
  }
}

async function addEmployee() {
  addError.value = ''
  inviteOutcome.value = null
  linkCopied.value = false

  const trimmedName = newName.value.trim()
  const trimmedEmail = newEmail.value.trim().toLowerCase()
  const sendEmail = inviteDeliveryMode.value === 'email'
  const cleanMessage = sendEmail ? normalizeInviteCustomMessage(inviteCustomMessage.value) : ''

  if (!trimmedName) {
    addError.value = 'Enter the employee’s full name.'
    return
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
    addError.value = 'Enter a valid work email address.'
    return
  }

  adding.value = true
  const result = await manageEmployee({
    action: 'create',
    email: trimmedEmail,
    full_name: trimmedName,
    department: newDepartment.value,
    role: newRole.value,
    send_email: sendEmail,
    custom_message: cleanMessage || undefined,
  })
  adding.value = false
  if (result.error) {
    addError.value = result.error
    return
  }

  const emailSent = result.email_sent !== false && sendEmail
  await logActivity(
    auth.profile?.id,
    emailSent
      ? `Added ${trimmedName} as ${newRole.value} (${newDepartment.value}) and sent an invite via Resend`
      : `Added ${trimmedName} as ${newRole.value} (${newDepartment.value}) and generated a manual invite link`,
  )

  inviteOutcome.value = {
    fullName: trimmedName,
    email: trimmedEmail,
    department: newDepartment.value,
    role: newRole.value,
    emailSent,
    inviteLink: result.invite_link ?? '',
    expiresNote: result.expires_note ?? 'This invitation link is valid for 30 days and can be used once to set a password.',
    customMessage: cleanMessage,
  }
  resetAddForm()
  await loadEmployees()
}

async function toggleActive(e: Profile) {
  const deactivating = isActive(e)
  if (
    deactivating &&
    !window.confirm(
      `Deactivate ${e.full_name}?\n\nThey won't be able to sign in and will disappear from reports. Their history is kept and you can reactivate them any time.`,
    )
  )
    return
  busyId.value = e.id
  rowError.value = ''
  const result = await manageEmployee({ action: deactivating ? 'deactivate' : 'reactivate', id: e.id })
  busyId.value = null
  if (result.error) {
    rowError.value = result.error
    return
  }
  await logActivity(auth.profile?.id, `${deactivating ? 'Deactivated' : 'Reactivated'} ${e.full_name}`)
  await loadEmployees()
}

async function deleteEmployee(e: Profile) {
  if (
    !window.confirm(
      `Delete ${e.full_name} permanently?\n\nThis removes their account and ALL their training history (completions, quiz attempts, badges). This cannot be undone.\n\nIf you only want to stop them signing in, use Deactivate instead.`,
    )
  )
    return
  busyId.value = e.id
  rowError.value = ''
  const result = await manageEmployee({ action: 'delete', id: e.id })
  busyId.value = null
  if (result.error) {
    rowError.value = result.error
    return
  }
  await logActivity(auth.profile?.id, `Deleted ${e.full_name}`)
  await loadEmployees()
}

function isOverdue(e: Profile) {
  return !!e.due_date && e.due_date < today
}

const missingInviteSecrets = computed(() => {
  if (!inviteStatus.value || inviteStatus.value.configured) return []
  const missing: string[] = []
  if (!inviteStatus.value.supabaseUrlPresent) missing.push('SUPABASE_URL')
  if (!inviteStatus.value.serviceRoleKeyPresent) missing.push('SUPABASE_SERVICE_ROLE_KEY')
  if (!inviteStatus.value.resendApiKeyPresent) missing.push('RESEND_API_KEY')
  return missing
})

function downloadSampleCsv() {
  downloadCsvFile(`${SAMPLE_EMPLOYEE_CSV}\n`, 'captain-lms-employees-sample.csv')
}

function onCsvSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  importResults.value = []
  lastImportedRows.value = []
  csvSkipped.value = []
  csvError.value = ''
  file.text().then((text) => {
    const parsed = parseEmployeeCsvDetailed(text)
    csvPreview.value = parsed.rows
    csvSkipped.value = parsed.skipped
    if (parsed.headerError) {
      csvError.value = parsed.headerError
    } else if (!parsed.rows.length) {
      csvError.value = 'No valid employee rows found. Make sure the CSV has Name, Email, Department headers and at least one valid email row.'
    }
  })
}

const failedRetryRows = computed(() => {
  const failedEmails = new Set(
    importResults.value.filter((r) => !r.success && r.email).map((r) => r.email.trim().toLowerCase()),
  )
  return lastImportedRows.value.filter((r) => failedEmails.has(r.email.trim().toLowerCase()))
})

async function runImport() {
  if (!csvPreview.value.length || importing.value || retryingFailed.value) return
  const rowsToInvite = [...csvPreview.value]
  importing.value = true
  importResults.value = []
  csvError.value = ''
  lastImportedRows.value = rowsToInvite
  importProgress.value = { done: 0, total: rowsToInvite.length }

  const { results, error } = await bulkInviteEmployees(rowsToInvite, (done, total) => {
    importProgress.value = { done, total }
  })
  importResults.value = results
  if (error) {
    csvError.value = error
  }

  const successCount = results.filter((r) => r.success).length
  if (successCount > 0) {
    await logActivity(auth.profile?.id, `Bulk-invited ${successCount} of ${rowsToInvite.length} employees via Resend CSV import`)
    await loadEmployees()
  }
  if (results.length > 0) {
    csvPreview.value = []
    csvSkipped.value = []
    if (csvInputRef.value) csvInputRef.value.value = ''
  }
  importing.value = false
}

async function retryFailedImport() {
  const rowsToRetry = [...failedRetryRows.value]
  if (!rowsToRetry.length || importing.value || retryingFailed.value) return

  retryingFailed.value = true
  csvError.value = ''
  importProgress.value = { done: 0, total: rowsToRetry.length }

  const { results: retryResults, error } = await bulkInviteEmployees(rowsToRetry, (done, total) => {
    importProgress.value = { done, total }
  })

  if (error) {
    csvError.value = error
  }

  const retryMap = new Map(retryResults.map((r) => [r.email.trim().toLowerCase(), r]))
  importResults.value = importResults.value.map((prev) => {
    const updated = retryMap.get(prev.email.trim().toLowerCase())
    return updated ?? prev
  })

  const retriedSuccessCount = retryResults.filter((r) => r.success).length
  if (retriedSuccessCount > 0) {
    await logActivity(
      auth.profile?.id,
      `Retried failed invites: invited ${retriedSuccessCount} of ${rowsToRetry.length} employees via Resend`,
    )
    await loadEmployees()
  }

  retryingFailed.value = false
}
</script>

<template>
  <div>
    <div class="topline">
      <div><h2>Employees</h2></div>
      <button class="btn btn-primary btn-sm" @click="showAddForm = !showAddForm">{{ showAddForm ? 'Close' : '+ Add employee' }}</button>
    </div>

    <div v-if="showAddForm" class="card add-emp-card">
      <div class="add-emp-grid">
        <div class="add-emp-form-col">
          <div class="add-emp-head">
            <div>
              <h3>Add an employee</h3>
              <p class="hint" style="margin-top: 2px">
                Create their account and deliver a secure onboarding link valid for 30 days.
              </p>
            </div>
          </div>

          <div
            v-if="inviteDeliveryMode === 'email' && missingInviteSecrets.length"
            class="invite-alert invite-alert-danger"
          >
            Email delivery is not configured yet (missing <strong>{{ missingInviteSecrets.join(', ') }}</strong>).
            Add these server secrets to send emails automatically, or switch to
            <button type="button" class="invite-inline-link" @click="inviteDeliveryMode = 'manual'">
              Generate link only
            </button>
            to share the invite link manually.
          </div>
          <div
            v-else-if="inviteDeliveryMode === 'email' && inviteStatus?.fromDomainIsPlaceholder"
            class="invite-alert invite-alert-warn"
          >
            <code>LMS_FROM_EMAIL</code> still uses placeholder domain
            <strong>{{ inviteStatus.fromDomain }}</strong>. Verify your domain at
            <strong>resend.com/domains</strong> before emailing external employees.
          </div>

          <div class="add-emp-row">
            <div class="field">
              <label for="add-emp-name">Full name</label>
              <input id="add-emp-name" v-model="newName" type="text" placeholder="e.g. Amina Noor" />
            </div>
            <div class="field">
              <label for="add-emp-email">Work email</label>
              <input id="add-emp-email" v-model="newEmail" type="email" placeholder="amina@company.com" />
              <p v-if="!isEmailFormatValid" class="hint" style="color: var(--danger); margin-top: 4px">
                Enter a valid email address.
              </p>
            </div>
          </div>

          <div class="add-emp-row">
            <div class="field">
              <label for="add-emp-dept">Department</label>
              <select id="add-emp-dept" v-model="newDepartment">
                <option value="General">General</option>
                <option v-for="d in departments" :key="d.id" :value="d.name">{{ d.name }}</option>
              </select>
            </div>
            <div class="field">
              <label for="add-emp-role">Role</label>
              <select id="add-emp-role" v-model="newRole">
                <option value="employee">Employee</option>
                <option value="hr">HR (read-only insights)</option>
                <option value="manager">Manager (department team)</option>
                <option value="admin">Admin (full control)</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>Invitation delivery</label>
            <div class="delivery-options" role="radiogroup" aria-label="Invitation delivery method">
              <button
                type="button"
                class="delivery-option"
                :class="{ active: inviteDeliveryMode === 'email' }"
                role="radio"
                :aria-checked="inviteDeliveryMode === 'email'"
                @click="inviteDeliveryMode = 'email'"
              >
                <span class="delivery-radio" />
                <span class="delivery-copy">
                  <strong>Send invite link via email</strong>
                  <span>Emails a branded invitation with their 30-day onboarding link.</span>
                </span>
              </button>
              <button
                type="button"
                class="delivery-option"
                :class="{ active: inviteDeliveryMode === 'manual' }"
                role="radio"
                :aria-checked="inviteDeliveryMode === 'manual'"
                @click="inviteDeliveryMode = 'manual'"
              >
                <span class="delivery-radio" />
                <span class="delivery-copy">
                  <strong>Generate link only</strong>
                  <span>Creates the account and returns a private link to share manually.</span>
                </span>
              </button>
            </div>
          </div>

          <div v-if="inviteDeliveryMode === 'email'" class="field">
            <div class="msg-label-row">
              <label for="add-emp-msg" style="margin: 0">Personal message (optional)</label>
              <span class="msg-counter">{{ inviteCustomMessage.length }} / {{ MAX_INVITE_MESSAGE_LENGTH }}</span>
            </div>
            <textarea
              id="add-emp-msg"
              v-model="inviteCustomMessage"
              :maxlength="MAX_INVITE_MESSAGE_LENGTH"
              rows="3"
              placeholder="Welcome to the team! Please complete your onboarding courses this week."
            />
          </div>

          <div class="add-emp-actions">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="!canSubmitAddEmployee"
              @click="addEmployee"
            >
              <template v-if="adding">
                {{ inviteDeliveryMode === 'email' ? 'Sending invite email…' : 'Generating invite link…' }}
              </template>
              <template v-else>
                {{ inviteDeliveryMode === 'email' ? 'Send invite email' : 'Create & generate invite link' }}
              </template>
            </button>
            <button
              v-if="newName || newEmail || inviteCustomMessage"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="adding"
              @click="resetAddForm"
            >
              Clear form
            </button>
          </div>

          <p v-if="addError" class="hint" style="margin-top: 10px; color: var(--danger)">{{ addError }}</p>

          <div v-if="inviteOutcome" class="invite-success-box">
            <div class="invite-success-head">
              <div>
                <strong>
                  {{
                    inviteOutcome.emailSent
                      ? 'Invitation email sent'
                      : 'Account created — invite link ready'
                  }}
                </strong>
                <p>
                  <template v-if="inviteOutcome.emailSent">
                    Delivered to <strong>{{ inviteOutcome.email }}</strong> via Resend.
                  </template>
                  <template v-else>
                    Share this private link with <strong>{{ inviteOutcome.fullName }}</strong> ({{ inviteOutcome.email }}).
                  </template>
                </p>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" @click="dismissInviteOutcome">Dismiss</button>
            </div>

            <div v-if="inviteOutcome.inviteLink" class="invite-link-row">
              <input
                type="text"
                readonly
                :value="inviteOutcome.inviteLink"
                aria-label="Generated employee invitation link"
                class="invite-link-input"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <button type="button" class="btn btn-primary btn-sm" @click="copyInviteLink">
                {{ linkCopied ? 'Copied ✓' : 'Copy link' }}
              </button>
              <a
                v-if="manualMailtoHref"
                :href="manualMailtoHref"
                class="btn btn-ghost btn-sm invite-draft-btn"
              >
                Open email draft
              </a>
            </div>
            <p class="invite-expiry-note">{{ inviteOutcome.expiresNote }}</p>
          </div>
        </div>

        <div class="add-emp-preview-col">
          <div class="preview-caption">
            {{ inviteDeliveryMode === 'email' ? 'Live email preview' : 'Manual link summary' }}
          </div>

          <div v-if="inviteDeliveryMode === 'email'" class="email-preview-shell" aria-label="Live invitation email preview">
            <div class="email-meta-bar">
              <div><span>To</span> {{ previewEmail }}</div>
              <div><span>Subject</span> You're invited to Captain LMS</div>
            </div>
            <div class="email-paper">
              <div class="email-accent-bar" />
              <div class="email-brand-bar">
                <span class="email-logo-pill">
                  <img :src="COMPANY_LOGO_PATH" alt="Captain LMS" />
                </span>
                <div>
                  <strong>Captain LMS</strong>
                  <span>Onboarding Invitation</span>
                </div>
              </div>
              <div class="email-body">
                <h4>Welcome aboard, {{ previewFirstName }}</h4>
                <p class="email-lead">
                  You have been invited to join <strong>Captain LMS</strong>. Use the secure button below to activate your account and set your password.
                </p>

                <div v-if="previewMessage" class="email-note-box">
                  <span class="email-note-label">Message from your administrator</span>
                  <p>{{ previewMessage }}</p>
                </div>

                <div class="email-summary-card">
                  <div><span>Work Email</span><strong>{{ previewEmail }}</strong></div>
                  <div><span>Department</span><strong>{{ newDepartment }}</strong></div>
                  <div><span>Role</span><strong>{{ previewRoleLabel }}</strong></div>
                </div>

                <div class="email-cta-mock">Accept Invitation &amp; Set Password</div>

                <p class="email-foot-note">
                  Single-use secure link · Valid for 30 days.
                </p>
              </div>
            </div>
          </div>

          <div v-else class="manual-summary-card">
            <h4>Share via your preferred channel</h4>
            <p>
              When you click <strong>Create &amp; generate invite link</strong>, the employee account is created immediately without sending an automated email.
            </p>
            <ol>
              <li>Copy the secure invitation link shown after creation.</li>
              <li>Paste it into Slack, Microsoft Teams, WhatsApp, or click <strong>Open email draft</strong> to send from your own inbox.</li>
              <li>The link remains valid for <strong class="num-font">30 days</strong> and lets the employee set their password once.</li>
            </ol>
            <div class="manual-meta">
              <div><span>Recipient</span><strong>{{ previewEmail }}</strong></div>
              <div><span>Department</span><strong>{{ newDepartment }}</strong></div>
              <div><span>Role</span><strong>{{ previewRoleLabel }}</strong></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="card" style="padding: 18px; margin-bottom: 20px; max-width: 600px">
      <div class="panel-title" style="display: flex; align-items: center; justify-content: space-between; gap: 10px">
        <h3>Bulk import (CSV)</h3>
        <button type="button" class="btn btn-ghost btn-sm" @click="downloadSampleCsv">Download sample CSV</button>
      </div>
      <p class="hint" style="margin-bottom: 10px">
        Upload a CSV with <code>Name, Email, Department</code> columns (header row required). Invitations are sent in
        batches via Resend so bulk imports are not limited by Supabase's 2/hour email cap.
      </p>

      <div
        v-if="missingInviteSecrets.length"
        style="margin-bottom: 12px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--danger); background: var(--danger-soft); font-size: 12.5px; color: var(--danger)"
      >
        Resend bulk invite setup incomplete — missing server secret(s):
        <strong>{{ missingInviteSecrets.join(', ') }}</strong>. Add them in your hosting environment variables
        (Netlify, Vercel, or AI Studio <strong>Settings → Secrets</strong>) and redeploy before sending invitations.
      </div>
      <div
        v-else-if="inviteStatus?.fromDomainIsPlaceholder"
        style="margin-bottom: 12px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--brass); background: var(--brass-soft); font-size: 12.5px; color: var(--brass-strong)"
      >
        <code>LMS_FROM_EMAIL</code> is set to placeholder domain <strong>{{ inviteStatus.fromDomain }}</strong>. Verify
        your sending domain at <strong>resend.com/domains</strong> and update <code>LMS_FROM_EMAIL</code> to send to
        external employees.
      </div>

      <input ref="csvInputRef" type="file" accept=".csv,text/csv" aria-label="Upload employee CSV file" @change="onCsvSelected" />
      <p v-if="csvError" class="hint" style="color: var(--danger); margin-top: 8px">{{ csvError }}</p>

      <div v-if="csvSkipped.length" style="margin-top: 10px; font-size: 12.5px; color: var(--brass-strong)">
        <p style="margin-bottom: 4px; font-weight: 600">{{ csvSkipped.length }} row(s) skipped from CSV:</p>
        <div v-for="(s, i) in csvSkipped.slice(0, 5)" :key="i">Line {{ s.line }}: {{ s.reason }}</div>
        <p v-if="csvSkipped.length > 5" class="hint">…and {{ csvSkipped.length - 5 }} more skipped</p>
      </div>

      <div v-if="csvPreview.length" style="margin-top: 12px">
        <p class="hint">{{ csvPreview.length }} valid row(s) ready to invite via Resend:</p>
        <div v-for="(r, i) in csvPreview.slice(0, 10)" :key="i" style="font-size: 12.5px; color: var(--ink-soft)">
          {{ r.full_name }} — {{ r.email }} — {{ r.department }}<span v-if="r.role"> ({{ r.role }})</span>
        </div>
        <p v-if="csvPreview.length > 10" class="hint">…and {{ csvPreview.length - 10 }} more</p>
        <button class="btn btn-primary btn-sm" style="margin-top: 10px" :disabled="importing || retryingFailed" @click="runImport">
          {{ importing ? `Sending batch (${importProgress.done} / ${importProgress.total})…` : `Invite ${csvPreview.length} employee(s)` }}
        </button>
      </div>

      <div v-if="(importing || retryingFailed) && importProgress.total > 0" style="margin-top: 12px">
        <div class="progress">
          <span :style="{ width: `${Math.round((importProgress.done / importProgress.total) * 100)}%` }"></span>
        </div>
      </div>

      <div v-if="importResults.length" style="margin-top: 12px">
        <p class="hint" style="margin-bottom: 6px">
          {{ importResults.filter((r) => r.success).length }} invited ·
          {{ importResults.filter((r) => !r.success).length }} failed
        </p>
        <div v-for="(r, i) in importResults" :key="i" style="font-size: 12.5px" :style="{ color: r.success ? 'var(--teal)' : 'var(--danger)' }">
          {{ r.email || 'Import' }} — {{ r.success ? `Invited${r.provider ? ` (${r.provider})` : ''}` : r.error }}
        </div>
        <button
          v-if="failedRetryRows.length > 0"
          class="btn btn-ghost btn-sm"
          style="margin-top: 10px"
          :disabled="importing || retryingFailed"
          @click="retryFailedImport"
        >
          {{
            retryingFailed
              ? `Retrying ${importProgress.done} / ${importProgress.total}…`
              : `Retry Failed Invites (${failedRetryRows.length})`
          }}
        </button>
      </div>
    </div>

    <div v-if="inactiveCount" style="margin-bottom: 10px">
      <label style="display: inline-flex; align-items: center; gap: 6px; font-weight: 400">
        <input v-model="showInactive" type="checkbox" style="width: auto" />
        Show {{ inactiveCount }} inactive
      </label>
    </div>
    <p v-if="rowError" class="hint" style="color: var(--danger); margin-bottom: 8px">{{ rowError }}</p>

    <div class="card table-wrap">
      <table>
        <thead>
          <tr>
            <th class="sortable" :aria-sort="ariaSort('name')" @click="toggle('name')">
              Name <span class="sort-ind">{{ indicator('name') }}</span>
            </th>
            <th class="sortable" :aria-sort="ariaSort('department')" @click="toggle('department')">
              Department <span class="sort-ind">{{ indicator('department') }}</span>
            </th>
            <th class="sortable" :aria-sort="ariaSort('role')" @click="toggle('role')">
              Role <span class="sort-ind">{{ indicator('role') }}</span>
            </th>
            <th class="sortable" :aria-sort="ariaSort('deadline')" @click="toggle('deadline')">
              Deadline <span class="sort-ind">{{ indicator('deadline') }}</span>
            </th>
            <th class="sortable" :aria-sort="ariaSort('status')" @click="toggle('status')">
              Status <span class="sort-ind">{{ indicator('status') }}</span>
            </th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in sortedEmployees" :key="e.id" :style="{ opacity: isActive(e) ? 1 : 0.55 }">
            <td style="font-weight: 600">
              <RouterLink :to="`/admin/employees/${e.id}`" style="display: flex; align-items: center; gap: 10px; text-decoration: none">
                <div class="avatar" style="width: 26px; height: 26px; font-size: 11px">
                  {{ initialsOf(e.full_name) }}
                </div>
                {{ e.full_name }}
              </RouterLink>
            </td>
            <td>{{ e.department }}</td>
            <td><span class="pill pill-outline">{{ e.role }}</span></td>
            <td>
              <span v-if="isOverdue(e)" class="pill pill-danger">Overdue · {{ e.due_date }}</span>
              <span v-else-if="e.due_date" style="color: var(--ink-soft)">{{ e.due_date }}</span>
              <span v-else style="color: var(--ink-soft)">—</span>
            </td>
            <td><span :class="['pill', isActive(e) ? 'pill-teal' : 'pill-muted']">{{ isActive(e) ? 'Active' : 'Inactive' }}</span></td>
            <td style="white-space: nowrap">
              <RouterLink class="btn btn-ghost btn-sm" :to="`/admin/employees/${e.id}`">Edit</RouterLink>
              <button
                v-if="e.id !== auth.profile?.id"
                class="btn btn-ghost btn-sm"
                style="margin-left: 4px"
                :disabled="busyId === e.id"
                @click="toggleActive(e)"
              >
                {{ isActive(e) ? 'Deactivate' : 'Reactivate' }}
              </button>
              <button
                v-if="e.id !== auth.profile?.id"
                class="btn btn-ghost btn-sm"
                style="margin-left: 4px; color: var(--danger)"
                :disabled="busyId === e.id"
                @click="deleteEmployee(e)"
              >
                Delete
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.add-emp-card {
  padding: 22px;
  margin-bottom: 20px;
}
.add-emp-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 24px;
  align-items: start;
}
.add-emp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.add-emp-head h3 {
  font-size: 18px;
  margin: 0;
}
.add-emp-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.invite-alert {
  margin-bottom: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
}
.invite-alert-danger {
  border: 1px solid var(--danger);
  background: var(--danger-soft);
  color: var(--danger);
}
.invite-alert-warn {
  border: 1px solid var(--brass);
  background: var(--brass-soft);
  color: var(--brass-strong);
}
.invite-inline-link {
  border: 0;
  padding: 0;
  margin: 0 2px;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
}
.delivery-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.delivery-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface-sunken);
  color: var(--ink);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.delivery-option:hover {
  border-color: var(--accent);
}
.delivery-option.active {
  border-color: var(--accent);
  background: rgba(221, 51, 51, 0.1);
}
.delivery-radio {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  border-radius: 50%;
  border: 2px solid var(--ink-soft);
  flex: none;
  position: relative;
}
.delivery-option.active .delivery-radio {
  border-color: var(--accent);
}
.delivery-option.active .delivery-radio::after {
  content: '';
  position: absolute;
  inset: 2px;
  border-radius: 50%;
  background: var(--accent);
}
.delivery-copy {
  display: grid;
  gap: 2px;
}
.delivery-copy strong {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
}
.delivery-copy span {
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--ink-soft);
}
.msg-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.msg-counter {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--ink-soft);
}
.add-emp-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.invite-success-box {
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid rgba(16, 185, 129, 0.45);
  background: rgba(16, 185, 129, 0.1);
}
.invite-success-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.invite-success-head strong {
  display: block;
  font-size: 14px;
  color: var(--teal);
}
.invite-success-head p {
  margin: 2px 0 0;
  font-size: 12.5px;
  color: var(--ink-soft);
}
.invite-success-head p strong {
  display: inline;
  font-size: inherit;
  color: var(--ink);
}
.invite-link-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.invite-link-input {
  flex: 1 1 220px;
  min-width: 0;
  font-family: var(--font-numeric);
  font-size: 12px;
}
.invite-draft-btn {
  text-decoration: none;
}
.invite-expiry-note {
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--ink-soft);
}
.preview-caption {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--ink-soft);
  margin-bottom: 10px;
}
.email-preview-shell {
  border-radius: 12px;
  border: 1px solid var(--border);
  overflow: hidden;
  background: #f3f5f9;
  color: #0f172a;
}
.email-meta-bar {
  padding: 10px 14px;
  background: #e9edf4;
  border-bottom: 1px solid #d5dce7;
  font-size: 11.5px;
  color: #334155;
  display: grid;
  gap: 3px;
}
.email-meta-bar span {
  display: inline-block;
  width: 50px;
  font-weight: 700;
  color: #64748b;
}
.email-paper {
  margin: 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  overflow: hidden;
}
.email-accent-bar {
  height: 3px;
  background: #dd3333;
}
.email-brand-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  background: #11131a;
  color: #ffffff;
  padding: 12px 16px;
}
.email-logo-pill {
  background: #ffffff;
  border-radius: 6px;
  padding: 3px 6px;
  display: inline-flex;
  align-items: center;
}
.email-logo-pill img {
  height: 20px;
  width: auto;
  display: block;
}
.email-brand-bar strong {
  display: block;
  font-size: 13px;
  line-height: 1.2;
}
.email-brand-bar div span {
  display: block;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #cbd5e1;
  margin-top: 1px;
}
.email-body {
  padding: 16px;
}
.email-body h4 {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 700;
  color: #0f172a;
}
.email-lead {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.5;
  color: #334155;
}
.email-note-box {
  margin: 0 0 12px;
  padding: 9px 11px;
  background: #fff7f7;
  border-left: 3px solid #dd3333;
  border-radius: 0 6px 6px 0;
}
.email-note-label {
  display: block;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: #b91c1c;
  margin-bottom: 2px;
}
.email-note-box p {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #1f2937;
  white-space: pre-wrap;
  word-break: break-word;
}
.email-summary-card {
  display: grid;
  gap: 5px;
  padding: 10px 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  margin-bottom: 14px;
  font-size: 12px;
}
.email-summary-card div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.email-summary-card span {
  color: #64748b;
  font-weight: 600;
}
.email-summary-card strong {
  color: #0f172a;
  font-weight: 600;
  text-align: right;
  word-break: break-all;
}
.email-cta-mock {
  display: inline-block;
  background: #dd3333;
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 700;
  padding: 9px 16px;
  border-radius: 7px;
  margin-bottom: 12px;
}
.email-foot-note {
  margin: 0;
  font-size: 11px;
  color: #64748b;
}
.manual-summary-card {
  padding: 18px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface-sunken);
}
.manual-summary-card h4 {
  margin: 0 0 8px;
  font-size: 15px;
}
.manual-summary-card p {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink-soft);
}
.manual-summary-card ol {
  margin: 0 0 14px;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--ink);
}
.manual-meta {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: grid;
  gap: 5px;
  font-size: 12.5px;
}
.manual-meta div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.manual-meta span {
  color: var(--ink-soft);
}
.num-font {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 960px) {
  .add-emp-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .add-emp-row,
  .delivery-options {
    grid-template-columns: 1fr;
  }
}
</style>
