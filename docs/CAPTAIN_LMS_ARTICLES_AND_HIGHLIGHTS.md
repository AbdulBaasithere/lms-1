# Captain LMS — Written Articles & Feature Highlights

> Ready-to-use highlighted points and concise write-ups covering **Captain LMS (v5.4+)**. Copy any section directly into presentations, leadership briefs, newsletters, proposals, onboarding decks, or internal documentation.

---

## 1. Executive Overview — Transforming Workplace Training

- **Purpose-built learning platform** tailored for department-specific training, compliance tracking, and measurable employee development.
- **Zero-clutter role separation** ensuring employees, managers, HR teams, and admins each see only the tools and data relevant to their responsibilities.
- **End-to-end training lifecycle** uniting course creation, multimedia delivery, skip-proof verification, timed assessments, automated reminders, analytics, and official PDF certification.
- **Cost-efficient, modern cloud architecture** powered by Vue 3, TypeScript, Vite, Supabase (Postgres + Auth + Edge Functions), Netlify, and Resend.
- **Production portal & branding** hosted at `https://lmscaptain.netlify.app/` with unified Obsidian & Crimson theming, Rockwell Extra Bold heading typography, and official Captain logo branding across app screens and outgoing emails.

---

## 2. Four Role-Based Portals

- **Employee Portal (`/app/*`)**
  - Personalized dashboard with continue-learning card, learning streak, study-time goal tracker, upcoming deadlines, and recent activity.
  - Course Catalog with search, category filters, color-coded audience cards, and cross-department **Assigned to me** visibility.
  - Certificates & Badges Hub showcasing completion metrics, milestone progress bars, custom recognition badges, and downloadable PDF certificates.
- **Manager Portal (`/manager/*`)**
  - Team progress dashboard with status filters, sortable completion tables, and at-risk / overdue flags.
  - People-by-course **Team Heatmap** for instant visibility into skill gaps and training bottlenecks.
  - Scoped access limited strictly to the manager's department and direct reports.
- **HR Portal (`/hr/*`)**
  - Read-only organization KPI overview tracking completion rates, compliance distribution, quiz scores, and active learner trends.
  - Compliance & Automated Notification Delivery Log with recipient visibility (`TO`, `CC`, and `BCC`).
- **Admin Portal (`/admin/*`)**
  - Full control over employees, audiences, courses, lessons, question banks, certificates, badges, academy tutorials, monitoring rules, dashboard widget visibility, and release notes.

---

## 3. Course Catalog & Skip-Proof Multimedia Learning

- **Flexible course grouping** linking structured lessons (modules) under published courses with custom categories and automatic audience color inheritance.
- **Full catalog visibility** ensuring all Admin-created published courses appear reliably across the Employee Catalog and Lesson Player—including newly created courses and custom categories.
- **Multi-format lesson delivery** supporting YouTube videos (privacy-enhanced `youtube-nocookie.com`), directly uploaded video files (MP4/etc.), and embedded documents (PDF, DOCX, PPTX).
- **Real watch-time tracking & skip-blocking** preventing fast-forwarding ahead of unwatched footage while allowing free rewinding (`-10s`, `-30s`, `Start over`, or progress-bar jump-back).
- **Automatic completion at 95%** watched, updating course progress, study time, streaks, and weekly goals in real time.
- **Full-screen video mode** available via the video corner button, playback control bar, or `F` keyboard shortcut—with cross-browser full-viewport fallback while retaining Play/Pause, Rewind, Captions, and skip-protection controls.
- **Closed captions support** with selectable language tracks (English, Spanish, French, Hindi, Urdu) on YouTube lessons.

---

## 4. Interactive Quizzes & AI Question Generator

- **Timed quiz engine** with one-question-at-a-time focus, cooldowns, immediate feedback, attempt caps, and Admin-grantable extra attempts.
- **Course Practice Quizzes** drawn dynamically from each course's lesson question banks.
- **Configurable quiz triggers** supporting per-module quizzes for General courses and milestone quizzes for department tracks.
- **AI Quiz Generator (Gemini-powered)** drafting balanced multiple-choice questions directly from uploaded PDF, DOCX, PPTX, or YouTube lesson materials.
- **Customizable generation controls** allowing Admins to pick question counts (3–30), difficulty mode (Mixed / Easy / Medium / Hard), and custom steering instructions.
- **Resilient multi-model fallback** automatically retrying transient server errors across Gemini models for reliable question generation.
- **Human-in-the-loop review** letting Admins edit, approve, untick, append, or replace generated questions before publishing.

---

## 5. Gamification, Badges & Organization Leaderboard

- **Milestone & Achievement Badges** powered by configurable eligibility rules (completed course duration, total courses completed, and certificates earned) with **All / Unlocked / In-progress** filters.
- **Custom Recognition Badges** created and directly awarded by Admins with personalized citation notes (and optional revocation).
- **Interactive Badge Tooltips** explaining unlock criteria for locked badges and displaying passing scores, attempts, and earned dates for unlocked ones.
- **Organization Leaderboard** available to Employees, Managers, HR, and Admins with a top-three podium layout and personal standing highlight.
- **Transparent scoring & filtering** across `7d`, `30d`, and `All-time` windows, department filters, search, a Scoring Guide, and expandable learner breakdowns.

---

## 6. Official Certificates & PDF Template Studio

- **Create & Issue Certificates** tab allowing Admins to issue official credentials to individuals or groups with optional course links, credit hours, and citations.
- **Automatic unlock on 100% completion** presenting employees with an instant PDF certificate download modal and ongoing access in their Credentials Hub.
- **Custom PDF Template Alignment Tool** letting Admins upload their own PDF certificate design to preserve 100% of corporate fonts, borders, and branding without layout distortion.
- **Full lifecycle management** including live preview, instant download, and revocation controls.

---

## 7. Captain Academy & Guided Onboarding Tour

- **Dedicated Tutorials & Guides hub (`/app/tutorials`)** where employees search, filter by category, watch embedded videos, read step-by-step instructions, and track tutorial progress (`Not Started` → `In Progress` → `Completed`).
- **Full Admin Tutorial Manager (`/admin/tutorials`)** supporting video uploads, external URLs (YouTube/Vimeo/Loom/direct files), thumbnails, durations, department visibility, publish toggles, and completion analytics.
- **Direct video download option** in Admin → Academy Tutorials for uploaded and direct-hosted video files.
- **11 built-in screen-recorded demo tutorials** covering every core Employee and Admin workflow.
- **First-login Interactive Onboarding Tour** automatically walking new employees (7 steps) and admins (5 steps) through live screens paired with matching tutorial videos.
- **On-demand replay** available anytime via **Show Walkthrough & Demo Again** (Employee Account) and **Show Admin Demo Tour Again** (Admin Dashboard Settings).

---

## 8. Automated Course Monitoring & Branded Email Communications

- **End-to-end automated alert lifecycle** covering:
  - Immediate **Course Start** confirmation on the first lesson opened.
  - **7-day Inactivity Reminders** (configurable threshold) that automatically reset whenever a learner resumes activity.
  - **Upcoming Deadline Reminders** strictly at `7`, `3`, and `1` day (**FINAL REMINDER**) prior to due dates.
  - **Overdue Escalation Alerts** once assigned deadlines pass.
- **Automatic stop at 100% completion** permanently suppressing all pending reminders the moment a learner finishes their track.
- **Atomic duplicate prevention** enforcing unique database `idempotency_key` constraints so concurrent runs never send duplicate emails.
- **Flexible stakeholder routing (`CC` / `BCC` / `None`)** available both globally in Automated Monitoring Settings and via an optional toggle on Verification Test Emails—plus optional additional BCC recipients and `BCC:` visibility across delivery history logs.
- **Verified sender protection** standardized on `uae.mis1@captainandcompany.ae`, automatically overriding legacy unverified domains to prevent Resend delivery rejections.
- **Multi-provider email support** wired server-side for **Resend**, **Corporate SMTP Relay**, **Microsoft 365 (Graph API)**, and **Google Workspace (Gmail API)** with zero secrets exposed to the browser.
- **Branded HTML email templates** displaying the official **Captain company logo plaque** across all monitoring notifications, verification test emails, employee invitations, and weekly digest emails—using safe public asset URLs for reliable email-client rendering.
- **Admin Monitoring Dashboard (`/admin/monitoring`)** featuring live KPIs, filterable Action Queues, HTML email previews, one-click failed-delivery Retry, per-enrolment deadline/CC overrides, and live activity telemetry.

---

## 9. Analytics, Compliance & Admin Controls

- **Interactive KPI Analytics Dashboard** powered by Recharts: completion trends, compliance distribution, quiz performance, active learner trends, course funnels (Compare & Rates), and a when-people-learn heatmap.
- **Compliance tracker** with department/date filters and **Remind all overdue** quick actions.
- **Customizable dashboards per role** allowing Admins to toggle individual widgets on or off for Employees, Managers, and Admins (automatically hiding disabled pages from navigation).
- **Bulk CSV Employee Import** powered by the Resend Batch API (chunks of 25) with live progress tracking, sample CSV download, row-by-row validation reporting, **30-day single-use invite links** (configurable via `INVITE_LINK_TTL_DAYS`), and selective **Retry Failed Invites**.
- **Employee lifecycle management** including single/bulk invites, department reassignment with history safeguards, role editing, deactivation/reactivation, permanent deletion, and protection against removing the last active Admin.
- **In-app Release Notes (`/admin/release-notes`)** tracking version history cleanly up through **v5.4**.

---

## 10. Security & Production Reliability

- **Strict Row-Level Security (RLS)** ensuring employees see only their own records, managers see only their department/direct reports, and admins control organization-wide operations.
- **Server-side secret isolation** keeping API keys, SMTP passwords, OAuth credentials, and `SUPABASE_SERVICE_ROLE_KEY` exclusively in server/edge environments.
- **Authorized Edge Function endpoints** verifying `x-cron-secret`, `service_role`, or authenticated Admin/Employee JWTs before executing any job.
- **Long-lived, scanner-safe invitations** using HMAC-SHA256 signed single-use tokens (`INVITE_TOKEN_SECRET`, configurable `INVITE_LINK_TTL_DAYS`) verified server-side only on explicit form submission so email security scanners never consume links.
- **Configurable production links** driven by `VITE_APP_URL` and `LMS_PUBLIC_URL` (defaulting to `https://lmscaptain.netlify.app/`) so invite links, password setup redirects, and email buttons always route to the live portal.
- **Automated unit-test coverage** guarding monitoring logic, email templates/branding, bulk invites, signed invite tokens, course catalog visibility, academy downloads, fullscreen helpers, and release notes.

---

## 11. Ready-to-Use Short Write-Up Highlights

### A. Elevator Pitch (for Decks & Executive Overviews)
- **Captain LMS** is our unified corporate learning platform combining role-based training tracks, skip-proof video playback, AI-assisted quizzes, automated deadline monitoring, and instant PDF certification.
- Every employee sees only the courses assigned to their department or role—backed by live analytics, automated reminders, and gamified motivation.
- Built on modern cloud infrastructure with branded email communications, strict security, and zero manual spreadsheet chasing.

### B. Internal Launch / Newsletter Announcement
- **Training, Simplified:** Access all assigned courses, quizzes, and certificates in one portal at `https://lmscaptain.netlify.app/`.
- **Focused Learning:** Watch lessons at your own pace with full-screen viewing, rewind controls, captions, and automatic progress saving.
- **Stay on Track:** Receive branded confirmation, inactivity, and deadline reminders automatically—all stopping the moment you reach 100%.
- **Guided Start:** New users get a built-in interactive walkthrough and **Captain Academy** video tutorials anytime.
- **Earn Recognition:** Unlock milestone badges, climb the organization leaderboard, and download official PDF certificates instantly upon completion.

### C. Slide-Deck Bullet Points (Problem → Solution → Impact)
- **Challenge:** Fragmented training videos, manual follow-ups, unverified watch completion, and limited compliance visibility.
- **Solution:** Role-scoped Captain LMS with 95% skip-proof tracking, AI quiz drafting, automated `TO`/`CC`/`BCC` monitoring emails, and custom PDF certificates.
- **Impact:** Faster onboarding, higher compliance completion rates, accurate audit trails, and real-time leadership insight without extra admin overhead.

### D. Recent Update Highlights (v5.4 Snapshot)
- **30-Day Employee Invite Links:** Bulk and single invite links now stay valid for **30 days by default** (configurable via `INVITE_LINK_TTL_DAYS` or `0`/`never`) with scanner-safe, single-use server verification and an optional `INVITE_TOKEN_SECRET`.
- **Monitoring Sender & Copy Controls:** Standardized on `uae.mis1@captainandcompany.ae` with selectable `CC`, `BCC`, or `None` modes and delivery-log BCC visibility.
- **Branded Emails Everywhere:** Official Captain logo added to all monitoring, test, invite, and weekly digest emails.
- **Full-Screen Module Video Player:** Dedicated corner button, control-bar toggle, and `F` keyboard shortcut with skip protection retained.
- **Course Visibility & Portal Links:** All Admin-created published courses visible in Catalog/Player; invite and email links synced to `https://lmscaptain.netlify.app/`.
- **Academy & Typography:** Direct video downloads for uploaded Academy tutorials and **Rockwell Extra Bold** heading typography portal-wide.
