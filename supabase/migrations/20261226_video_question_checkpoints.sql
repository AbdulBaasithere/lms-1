-- Adds optional in-video checkpoint timestamps to quiz_questions.
-- When video_timestamp_seconds is NULL, the question behaves as a normal quiz-bank question.
-- When set (e.g. 90 for 1:30), the lesson player pauses the video at that time and asks the question.

alter table public.quiz_questions
  add column if not exists video_timestamp_seconds integer;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'quiz_questions_video_timestamp_non_negative'
  ) then
    alter table public.quiz_questions
      add constraint quiz_questions_video_timestamp_non_negative
      check (video_timestamp_seconds is null or video_timestamp_seconds >= 0);
  end if;
end $$;

create index if not exists idx_quiz_questions_module_timestamp
  on public.quiz_questions (module_id, video_timestamp_seconds)
  where video_timestamp_seconds is not null;

-- Refresh PostgREST schema cache immediately
notify pgrst, 'reload schema';
