-- Update LMS monitoring sender email to verified domain uae.mis1@captainandcompany.ae
-- and add optional CC/BCC recipient controls.

alter table public.notification_settings
  alter column sender_email set default 'uae.mis1@captainandcompany.ae';

alter table public.notification_settings
  add column if not exists copy_mode text not null default 'cc'
    check (copy_mode in ('cc', 'bcc', 'none'));

alter table public.notification_settings
  add column if not exists default_bcc_email text;

alter table public.email_notification_logs
  add column if not exists bcc_emails text[] not null default '{}';

update public.notification_settings
set
  sender_email = 'uae.mis1@captainandcompany.ae',
  lms_base_url = case
    when coalesce(trim(lms_base_url), '') = '' or lms_base_url like '%lms.yourcompany.com%' or lms_base_url like '%lms.captainandcompany.com%'
      then 'https://lmscaptain.netlify.app/'
    else lms_base_url
  end,
  updated_at = now()
where id = 1
  and (
    coalesce(trim(sender_email), '') = ''
    or lower(trim(sender_email)) like '%@captainandcompany.com'
    or lower(trim(sender_email)) like '%@yourcompany.com'
    or coalesce(trim(lms_base_url), '') = ''
    or lms_base_url like '%lms.yourcompany.com%'
  );
