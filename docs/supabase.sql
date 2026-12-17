-- Loop: Tabelle für Aktivitäten mit Zeilen-Sicherheit (jeder sieht nur seine eigenen)
create table if not exists public.activities (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  start_at    timestamptz not null,
  end_at      timestamptz,
  place       text,
  summary     jsonb,
  samples     jsonb not null,
  updated_at  timestamptz not null default now(),
  deleted     boolean not null default false
);

create index if not exists activities_user_start on public.activities (user_id, start_at desc);

alter table public.activities enable row level security;

create policy "eigene lesen"    on public.activities for select using (auth.uid() = user_id);
create policy "eigene anlegen"  on public.activities for insert with check (auth.uid() = user_id);
create policy "eigene ändern"   on public.activities for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "eigene löschen"  on public.activities for delete using (auth.uid() = user_id);
