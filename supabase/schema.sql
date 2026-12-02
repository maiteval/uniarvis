-- U.A.R.V.I.S. · Esquema opcional para "Amigos", estadísticas de uso y comentarios
-- Ejecutar este archivo completo en Supabase → SQL Editor → New query → Run.
-- Se puede ejecutar más de una vez sin errores.
-- La clave publicable (sb_publishable_... o la anon antigua) es pública: la seguridad la dan
-- las políticas RLS de abajo. Las funciones internas viven en el esquema "private", que la API no expone.
-- Los datos de bienestar (check-in, energía, ánimo, sueño, diario, notas, calificaciones)
-- NO tienen tabla aquí. Bienestar nunca se envía desde la app; calificaciones solo pasan (sin guardarse)
-- por la Edge Function arvis-chat si el estudiante acepta el chat con IA (ver docs/SUPABASE.md, sección 7).

grant usage on schema public to anon;

-- Permisos base. Quitamos los permisos anchos que Supabase da por defecto y los volvemos a dar
-- columna por columna donde hace falta (por ejemplo, en profiles solo se puede cambiar display_name).
grant usage on schema public to authenticated;

-- ===================== Tablas =====================

-- Perfil público mínimo: nombre visible y código para agregar amigos. Nada de bienestar.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  friend_code text not null unique check (friend_code ~ '^[A-Z]{8}$'),
  created_at timestamptz not null default now()
);
comment on table public.profiles is 'Nombre visible y código de amigo. No contiene datos de bienestar.';
comment on column public.profiles.friend_code is '8 letras mayúsculas generadas por el servidor; único en toda la tabla.';

create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references public.profiles (id) on delete cascade,
  addressee uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  constraint friendships_distinct check (requester <> addressee),
  constraint friendships_once unique (requester, addressee)
);
comment on table public.friendships is 'Solicitudes y amistades. Solo se escriben mediante RPC.';

-- Fechas que el usuario marca explícitamente como compartidas, por ramo.
-- local_id es el id local de S.events; nunca se envía el ramo completo ni sus notas.
create table if not exists public.shared_events (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  local_id text not null check (char_length(local_id) between 1 and 80),
  course_name text not null check (char_length(course_name) between 1 and 120),
  title text not null check (char_length(title) between 1 and 200),
  date date not null,
  type text not null check (type in ('evaluacion', 'entrega', 'control', 'otro')),
  updated_at timestamptz not null default now(),
  constraint shared_events_unique unique (owner, local_id)
);
comment on table public.shared_events is 'Solo fechas de los ramos que el usuario marca como compartidos.';

create table if not exists public.study_sessions (
  id uuid primary key default gen_random_uuid(),
  host uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  course_name text not null check (char_length(course_name) between 1 and 120),
  date date not null,
  start_time time not null,
  end_time time not null,
  place text check (place is null or char_length(place) <= 200),
  note text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  constraint study_sessions_hours check (end_time > start_time)
);
comment on table public.study_sessions is 'Sesiones de estudio: lugar/enlace y nota son visibles para los invitados.';

create table if not exists public.session_invites (
  session_id uuid not null references public.study_sessions (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'invited' check (status in ('invited', 'accepted', 'declined')),
  primary key (session_id, user_id)
);
comment on table public.session_invites is 'Invitaciones. El estado solo se cambia por RPC.';

-- Ahora que las tablas existen, quitamos los permisos anchos que Supabase da por defecto
-- y los volvemos a dar columna por columna más abajo (en profiles solo display_name es editable).
revoke all on public.profiles from anon, authenticated;
revoke all on public.friendships from anon, authenticated;
revoke all on public.shared_events from anon, authenticated;
revoke all on public.study_sessions from anon, authenticated;
revoke all on public.session_invites from anon, authenticated;

-- Índices de las claves foráneas (y de los filtros más usados).
create index if not exists friendships_requester_idx on public.friendships (requester);
create index if not exists friendships_addressee_idx on public.friendships (addressee);
create index if not exists friendships_status_idx on public.friendships (status);
create index if not exists shared_events_owner_idx on public.shared_events (owner);
create index if not exists shared_events_date_idx on public.shared_events (date);
create index if not exists study_sessions_host_idx on public.study_sessions (host);
create index if not exists study_sessions_date_idx on public.study_sessions (date);
create index if not exists session_invites_user_idx on public.session_invites (user_id);

-- updated_at se mantiene solo, sin depender de lo que envíe el cliente.
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at = now();
  return new;
end $$;
drop trigger if exists shared_events_touch on public.shared_events;
create trigger shared_events_touch before update on public.shared_events
  for each row execute function public.touch_updated_at();

-- ===================== Row Level Security =====================
alter table public.profiles enable row level security;
alter table public.friendships enable row level security;
alter table public.shared_events enable row level security;
alter table public.study_sessions enable row level security;
alter table public.session_invites enable row level security;

-- Registro corto para poder "Deshacer" al quitar un amigo (10 segundos). Sin acceso desde la API.
create table if not exists public.friendship_tombstones (
  actor uuid not null references auth.users (id) on delete cascade,
  other uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (actor, other)
);
alter table public.friendship_tombstones enable row level security;
revoke all on table public.friendship_tombstones from public, anon, authenticated;
create index if not exists friendship_tombstones_other_idx on public.friendship_tombstones (other);

-- ===================== Funciones internas (esquema private, no expuesto por la API) =====================
-- Son SECURITY DEFINER: leen las tablas sin aplicar RLS, lo que evita recursión entre políticas.
-- Al no estar en "public", nadie puede llamarlas como RPC para averiguar quién es amigo de quién.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select a is not null and b is not null and a <> b and exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  );
$$;

-- ¿El usuario actual está invitado a esa sesión? (Solo mira invitaciones, no la tabla de sesiones:
-- así la política de lectura de study_sessions funciona también al crear una sesión con RETURNING.)
create or replace function private.is_session_invitee(sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.session_invites i where i.session_id = sid and i.user_id = auth.uid()
  );
$$;

-- "Miembro" = anfitrión o invitado (así el anfitrión ve a sus invitados y los invitados se ven entre sí).
create or replace function private.is_session_member(sid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.study_sessions s
    where s.id = sid
      and (s.host = auth.uid() or exists (
        select 1 from public.session_invites i where i.session_id = s.id and i.user_id = auth.uid()))
  );
$$;

-- ¿Puedo ver el nombre de esta persona? Yo, amigos, solicitudes pendientes y compañeros de sesión.
create or replace function private.can_see_profile(pid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    pid = auth.uid()
    or private.are_friends(pid, auth.uid())
    or exists (
      select 1 from public.friendships f
      where f.status = 'pending'
        and ((f.requester = auth.uid() and f.addressee = pid) or (f.addressee = auth.uid() and f.requester = pid)))
    or exists (
      select 1 from public.study_sessions s
      where (s.host = auth.uid() or exists (
          select 1 from public.session_invites i where i.session_id = s.id and i.user_id = auth.uid()))
        and (s.host = pid or exists (
          select 1 from public.session_invites i2 where i2.session_id = s.id and i2.user_id = pid)))
  );
$$;

-- Código de amigo: 8 letras sin I ni O (para no confundirlas con 1 y 0), único.
create or replace function private.new_friend_code()
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  c text;
begin
  loop
    c := '';
    for k in 1..8 loop
      c := c || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.profiles p where p.friend_code = c);
  end loop;
  return c;
end $$;

revoke all on function private.are_friends(uuid, uuid) from public, anon;
revoke all on function private.is_session_invitee(uuid) from public, anon;
revoke all on function private.is_session_member(uuid) from public, anon;
revoke all on function private.can_see_profile(uuid) from public, anon;
revoke all on function private.new_friend_code() from public, anon, authenticated;
grant execute on function private.are_friends(uuid, uuid) to authenticated;
grant execute on function private.is_session_invitee(uuid) to authenticated;
grant execute on function private.is_session_member(uuid) to authenticated;
grant execute on function private.can_see_profile(uuid) to authenticated;

-- ===================== Perfil automático al crear la cuenta =====================
-- La app envía el nombre visible en los metadatos del registro (display_name). Si algo falla aquí,
-- la cuenta igual se crea y la app pide el nombre para crear el perfil desde el cliente.
create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n text := left(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 60);
begin
  if n = '' then n := 'Estudiante'; end if;
  insert into public.profiles (id, display_name, friend_code)
  values (new.id, n, private.new_friend_code())
  on conflict (id) do nothing;
  return new;
exception when others then
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ===================== Políticas =====================

-- profiles: nunca se puede buscar por friend_code (esa búsqueda ocurre solo dentro del RPC).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (private.can_see_profile(id));
drop policy if exists profiles_insert on public.profiles;
create policy profiles_insert on public.profiles for insert to authenticated
  with check (id = auth.uid() and friend_code ~ '^[A-Z]{8}$');
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
-- Solo se concede UPDATE de display_name; friend_code e id no se pueden cambiar.
grant select, insert on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

-- friendships: lectura y borrado para las partes. Sin INSERT/UPDATE directos: van por RPC.
drop policy if exists friendships_select on public.friendships;
create policy friendships_select on public.friendships for select to authenticated
  using (requester = auth.uid() or addressee = auth.uid());
drop policy if exists friendships_delete on public.friendships;
create policy friendships_delete on public.friendships for delete to authenticated
  using (requester = auth.uid() or addressee = auth.uid());
grant select, delete on public.friendships to authenticated;

-- shared_events: lectura para el dueño y sus amigos; escritura solo del dueño.
drop policy if exists shared_events_select on public.shared_events;
create policy shared_events_select on public.shared_events for select to authenticated
  using (owner = auth.uid() or private.are_friends(owner, auth.uid()));
drop policy if exists shared_events_insert on public.shared_events;
create policy shared_events_insert on public.shared_events for insert to authenticated
  with check (owner = auth.uid());
drop policy if exists shared_events_update on public.shared_events;
create policy shared_events_update on public.shared_events for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists shared_events_delete on public.shared_events;
create policy shared_events_delete on public.shared_events for delete to authenticated
  using (owner = auth.uid());
grant select, insert, update, delete on public.shared_events to authenticated;

-- study_sessions: lectura del anfitrión (comparación directa, sin volver a consultar la tabla)
-- y de los invitados; escritura solo del anfitrión.
drop policy if exists study_sessions_select on public.study_sessions;
create policy study_sessions_select on public.study_sessions for select to authenticated
  using (host = auth.uid() or private.is_session_invitee(id));
drop policy if exists study_sessions_insert on public.study_sessions;
create policy study_sessions_insert on public.study_sessions for insert to authenticated
  with check (host = auth.uid());
drop policy if exists study_sessions_update on public.study_sessions;
create policy study_sessions_update on public.study_sessions for update to authenticated
  using (host = auth.uid()) with check (host = auth.uid());
drop policy if exists study_sessions_delete on public.study_sessions;
create policy study_sessions_delete on public.study_sessions for delete to authenticated
  using (host = auth.uid());
grant select, insert, update, delete on public.study_sessions to authenticated;

-- session_invites: lectura de miembros; el anfitrión invita solo a sus amigos; sin UPDATE directo.
drop policy if exists session_invites_select on public.session_invites;
create policy session_invites_select on public.session_invites for select to authenticated
  using (private.is_session_member(session_id));
drop policy if exists session_invites_insert on public.session_invites;
create policy session_invites_insert on public.session_invites for insert to authenticated
  with check (
    status = 'invited'
    and exists (select 1 from public.study_sessions s where s.id = session_id and s.host = auth.uid())
    and private.are_friends(auth.uid(), user_id)
  );
drop policy if exists session_invites_delete on public.session_invites;
create policy session_invites_delete on public.session_invites for delete to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.study_sessions s where s.id = session_id and s.host = auth.uid())
  );
grant select, insert, delete on public.session_invites to authenticated;

-- Versiones anteriores de este script tenían los helpers en "public" (llamables como RPC). Se borran
-- después de recrear las políticas que los usaban.
drop function if exists public.are_friends(uuid, uuid);
drop function if exists public.is_session_member(uuid);

-- ===================== RPCs (escrituras sensibles) =====================
-- Todas exigen sesión iniciada y solo las puede ejecutar el rol authenticated.

-- Busca el código y crea la solicitud. Si la otra persona ya me invitó, la aceptamos.
create or replace function public.send_friend_request(code text)
returns void language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  target uuid;
  inverse uuid;
begin
  if me is null then raise exception 'Inicia sesión para agregar amigos.' using errcode = '28000'; end if;
  if code is null or length(btrim(code)) <> 8 then
    raise exception 'El código debe tener 8 letras.' using errcode = '22023';
  end if;
  select p.id into target from public.profiles p where p.friend_code = upper(btrim(code));
  if target is null then raise exception 'No encontramos ese código de amigo.' using errcode = '22023'; end if;
  if target = me then raise exception 'Ese código es tuyo.' using errcode = '22023'; end if;
  if private.are_friends(me, target) then return; end if;

  select f.id into inverse from public.friendships f
   where f.requester = target and f.addressee = me and f.status = 'pending' limit 1;
  if inverse is not null then
    update public.friendships f set status = 'accepted' where f.id = inverse;
    return;
  end if;

  insert into public.friendships (requester, addressee, status)
  values (me, target, 'pending')
  on conflict (requester, addressee) do nothing;
end $$;

-- Solo el destinatario puede responder. Rechazar borra la solicitud.
create or replace function public.respond_friend_request(id uuid, accept boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v public.friendships%rowtype;
begin
  if auth.uid() is null then raise exception 'Inicia sesión para responder.' using errcode = '28000'; end if;
  select * into v from public.friendships fr
   where fr.id = respond_friend_request.id and fr.addressee = auth.uid() and fr.status = 'pending';
  if not found then raise exception 'No encontramos esa solicitud.' using errcode = '22023'; end if;
  if accept then
    update public.friendships fr set status = 'accepted' where fr.id = v.id;
  else
    delete from public.friendships fr where fr.id = v.id;
  end if;
end $$;

create or replace function public.remove_friend(other uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  if other is null or not private.are_friends(auth.uid(), other) then return; end if;
  insert into public.friendship_tombstones (actor, other, at)
  values (auth.uid(), remove_friend.other, now())
  on conflict on constraint friendship_tombstones_pkey do update set at = now();
  delete from public.friendships f
   where f.status = 'accepted'
     and ((f.requester = auth.uid() and f.addressee = remove_friend.other)
       or (f.addressee = auth.uid() and f.requester = remove_friend.other));
end $$;

-- Deshacer "quitar amigo": solo dentro de 10 segundos y solo si fui yo quien lo quitó.
create or replace function public.restore_friend(other uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  if not exists (select 1 from public.friendship_tombstones t
                  where t.actor = auth.uid() and t.other = restore_friend.other
                    and t.at >= now() - interval '10 seconds') then
    raise exception 'El tiempo para deshacer ya pasó.' using errcode = '22023';
  end if;
  if not private.are_friends(auth.uid(), restore_friend.other) then
    insert into public.friendships (requester, addressee, status)
    values (auth.uid(), restore_friend.other, 'accepted')
    on conflict (requester, addressee) do update set status = 'accepted';
  end if;
  delete from public.friendship_tombstones t where t.actor = auth.uid() and t.other = restore_friend.other;
end $$;

-- Solo el invitado puede responder su propia invitación; no hay UPDATE directo.
create or replace function public.respond_session(sid uuid, status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  if status is null or status not in ('accepted', 'declined') then
    raise exception 'Estado de invitación no válido.' using errcode = '22023';
  end if;
  update public.session_invites i
     set status = respond_session.status
   where i.session_id = respond_session.sid and i.user_id = auth.uid();
  if not found then raise exception 'No tienes una invitación para esa sesión.' using errcode = '22023'; end if;
end $$;

-- Borra el usuario y, por cascada, perfil, amistades, fechas, sesiones e invitaciones.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  delete from auth.users where id = auth.uid();
end $$;

-- Supabase da EXECUTE a anon por defecto en funciones nuevas: se lo quitamos explícitamente.
revoke all on function public.send_friend_request(text) from public, anon;
revoke all on function public.respond_friend_request(uuid, boolean) from public, anon;
revoke all on function public.remove_friend(uuid) from public, anon;
revoke all on function public.restore_friend(uuid) from public, anon;
revoke all on function public.respond_session(uuid, text) from public, anon;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.send_friend_request(text) to authenticated;
grant execute on function public.respond_friend_request(uuid, boolean) to authenticated;
grant execute on function public.remove_friend(uuid) to authenticated;
grant execute on function public.restore_friend(uuid) to authenticated;
grant execute on function public.respond_session(uuid, text) to authenticated;
grant execute on function public.delete_my_account() to authenticated;

-- touch_updated_at es una función de trigger: no debe poder llamarse como RPC.
revoke all on function public.touch_updated_at() from public, anon, authenticated;

-- ===================== Estudiar juntos: salas de pomodoro compartidas =====================
-- El servidor guarda el estado del reloj (fase, ciclo, si corre y la hora exacta de término) y cada
-- participante lo consulta cada pocos segundos con room_sync. Todo cambio pasa por RPC: no hay
-- INSERT/UPDATE/DELETE directos. De Arvis solo se guardan los accesorios equipados, nunca su ánimo.
create table if not exists public.pomodoro_rooms (
  id uuid primary key default gen_random_uuid(),
  host uuid not null references public.profiles (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 80),
  course_name text not null default '' check (char_length(course_name) <= 120),
  focus_min int not null default 25 check (focus_min between 1 and 180),
  short_min int not null default 5 check (short_min between 1 and 180),
  long_min int not null default 15 check (long_min between 1 and 180),
  long_every int not null default 4 check (long_every between 2 and 12),
  phase text not null default 'focus' check (phase in ('focus', 'short', 'long')),
  cycle int not null default 0 check (cycle >= 0),
  running boolean not null default false,
  ends_at timestamptz,
  left_ms int not null default 1500000 check (left_ms >= 0),
  last_action text not null default 'created'
    check (last_action in ('created', 'start', 'pause', 'resume', 'skip', 'reset', 'advance', 'auto_pause')),
  last_actor uuid references public.profiles (id) on delete set null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.pomodoro_rooms is 'Salas de "Estudiar juntos": estado compartido del pomodoro.';

create table if not exists public.pomodoro_room_members (
  room_id uuid not null references public.pomodoro_rooms (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'invited' check (status in ('invited', 'joined', 'left')),
  last_seen timestamptz,
  arvis jsonb not null default '{}'::jsonb
    check (jsonb_typeof(arvis) = 'object' and octet_length(arvis::text) <= 300),
  invited_at timestamptz not null default now(),
  joined_at timestamptz,
  primary key (room_id, user_id)
);
comment on column public.pomodoro_room_members.arvis is 'Solo ids de accesorios por espacio (cabeza, cara, espalda, mano).';

create index if not exists pomodoro_rooms_host_idx on public.pomodoro_rooms (host);
create index if not exists pomodoro_rooms_last_actor_idx on public.pomodoro_rooms (last_actor);
create index if not exists pomodoro_room_members_user_idx on public.pomodoro_room_members (user_id);

alter table public.pomodoro_rooms enable row level security;
alter table public.pomodoro_room_members enable row level security;
revoke all on table public.pomodoro_rooms from public, anon, authenticated;
revoke all on table public.pomodoro_room_members from public, anon, authenticated;
grant select on public.pomodoro_rooms to authenticated;
grant select on public.pomodoro_room_members to authenticated;

-- ¿El usuario actual es (o fue invitado como) participante de esta sala?
create or replace function private.is_room_member(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.pomodoro_room_members m
    where m.room_id = rid and m.user_id = auth.uid() and m.status in ('invited', 'joined')
  );
$$;
revoke all on function private.is_room_member(uuid) from public, anon;
grant execute on function private.is_room_member(uuid) to authenticated;

drop policy if exists pomodoro_rooms_select on public.pomodoro_rooms;
create policy pomodoro_rooms_select on public.pomodoro_rooms for select to authenticated
  using (private.is_room_member(id));
drop policy if exists pomodoro_room_members_select on public.pomodoro_room_members;
create policy pomodoro_room_members_select on public.pomodoro_room_members for select to authenticated
  using (private.is_room_member(room_id));

-- Duración de una fase en milisegundos.
create or replace function private.room_phase_ms(r public.pomodoro_rooms, ph text)
returns int language sql immutable set search_path = public as $$
  select (case ph when 'focus' then r.focus_min when 'short' then r.short_min else r.long_min end) * 60000;
$$;

-- Deja solo accesorios válidos: espacios conocidos y ids cortos en minúsculas.
create or replace function private.room_clean_arvis(a jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  from jsonb_each(case when jsonb_typeof(a) = 'object' then a else '{}'::jsonb end) e
  where e.key in ('cabeza', 'cara', 'espalda', 'mano')
    and jsonb_typeof(e.value) = 'string'
    and (e.value #>> '{}') ~ '^[a-z0-9-]{0,40}$';
$$;

-- Una sala sin nadie conectado en las últimas 2 horas se considera terminada.
create or replace function private.room_is_stale(rid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from public.pomodoro_room_members m
    where m.room_id = rid and m.status = 'joined' and m.last_seen > now() - interval '2 hours'
  );
$$;

create or replace function private.room_close_if_empty(rid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.pomodoro_room_members m where m.room_id = rid and m.status = 'joined') then
    update public.pomodoro_rooms r set status = 'closed', running = false, ends_at = null, updated_at = now()
     where r.id = rid and r.status = 'open';
  end if;
end $$;

-- Se puede estar en una sola sala a la vez: al entrar a una, se sale de las demás.
create or replace function private.room_leave_others(me uuid, keep uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  rid uuid;
begin
  for rid in
    select m.room_id from public.pomodoro_room_members m
    where m.user_id = me and m.status = 'joined' and m.room_id <> keep
  loop
    update public.pomodoro_room_members m set status = 'left' where m.room_id = rid and m.user_id = me;
    perform private.room_close_if_empty(rid);
  end loop;
end $$;

-- Estado completo que ve cada participante: sala, participantes (sin los que salieron) y hora del servidor.
create or replace function private.room_state(rid uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'room', jsonb_build_object(
      'id', r.id, 'host', r.host, 'title', r.title, 'course_name', r.course_name,
      'focus_min', r.focus_min, 'short_min', r.short_min, 'long_min', r.long_min, 'long_every', r.long_every,
      'phase', r.phase, 'cycle', r.cycle, 'running', r.running,
      'ends_at_ms', case when r.ends_at is null then null else (extract(epoch from r.ends_at) * 1000)::bigint end,
      'left_ms', r.left_ms, 'last_action', r.last_action, 'last_actor', r.last_actor,
      'status', r.status, 'updated_at', r.updated_at),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
          'user_id', m.user_id, 'display_name', p.display_name, 'status', m.status,
          'online', m.status = 'joined' and m.last_seen > now() - interval '20 seconds',
          'arvis', m.arvis)
        order by m.joined_at nulls last, p.display_name)
      from public.pomodoro_room_members m
      join public.profiles p on p.id = m.user_id
      where m.room_id = r.id and m.status <> 'left'), '[]'::jsonb),
    'server_now', (extract(epoch from now()) * 1000)::bigint)
  from public.pomodoro_rooms r where r.id = rid;
$$;

revoke all on function private.room_phase_ms(public.pomodoro_rooms, text) from public, anon, authenticated;
revoke all on function private.room_clean_arvis(jsonb) from public, anon, authenticated;
revoke all on function private.room_is_stale(uuid) from public, anon, authenticated;
revoke all on function private.room_close_if_empty(uuid) from public, anon, authenticated;
revoke all on function private.room_leave_others(uuid, uuid) from public, anon, authenticated;
revoke all on function private.room_state(uuid) from public, anon, authenticated;

-- Crear una sala con mi configuración de pomodoro e invitar amigos (máximo 8 personas en total).
create or replace function public.create_pomodoro_room(
  title text, course_name text, focus_min int, short_min int, long_min int, long_every int, invitees uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  guests uuid[];
  g uuid;
  rid uuid;
begin
  if me is null then raise exception 'Inicia sesión para estudiar con amigos.' using errcode = '28000'; end if;
  select coalesce(array_agg(distinct x), '{}') into guests
    from unnest(coalesce(invitees, '{}'::uuid[])) as x where x is not null and x <> me;
  if cardinality(guests) > 7 then
    raise exception 'Una sala puede tener hasta 8 personas.' using errcode = '22023';
  end if;
  foreach g in array guests loop
    if not private.are_friends(me, g) then
      raise exception 'Solo puedes invitar a tus amigos.' using errcode = '22023';
    end if;
  end loop;

  insert into public.pomodoro_rooms (host, title, course_name, focus_min, short_min, long_min, long_every, left_ms, last_actor)
  values (me, left(btrim(coalesce(title, '')), 80), left(btrim(coalesce(course_name, '')), 120),
          coalesce(focus_min, 25), coalesce(short_min, 5), coalesce(long_min, 15), coalesce(long_every, 4),
          coalesce(focus_min, 25) * 60000, me)
  returning id into rid;

  insert into public.pomodoro_room_members (room_id, user_id, status, last_seen, joined_at)
  values (rid, me, 'joined', now(), now());
  insert into public.pomodoro_room_members (room_id, user_id, status)
  select rid, x, 'invited' from unnest(guests) as x;

  perform private.room_leave_others(me, rid);
  return private.room_state(rid);
end $$;

-- Aceptar una invitación (o volver a una sala de la que salí).
create or replace function public.join_room(room_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r public.pomodoro_rooms%rowtype;
begin
  if me is null then raise exception 'Inicia sesión para estudiar con amigos.' using errcode = '28000'; end if;
  select * into r from public.pomodoro_rooms x where x.id = join_room.room_id for update;
  if not found or not exists (select 1 from public.pomodoro_room_members m where m.room_id = r.id and m.user_id = me) then
    raise exception 'No tienes invitación a esa sala.' using errcode = '22023';
  end if;
  if r.status <> 'open' or (r.created_at < now() - interval '2 hours' and private.room_is_stale(r.id)) then
    raise exception 'Esa sala ya terminó.' using errcode = '22023';
  end if;
  if (select count(*) from public.pomodoro_room_members m where m.room_id = r.id and m.status = 'joined' and m.user_id <> me) >= 8 then
    raise exception 'La sala ya está llena.' using errcode = '22023';
  end if;
  update public.pomodoro_room_members m
     set status = 'joined', last_seen = now(), joined_at = coalesce(m.joined_at, now())
   where m.room_id = r.id and m.user_id = me;
  perform private.room_leave_others(me, r.id);
  return private.room_state(r.id);
end $$;

-- Salir de la sala (o rechazar la invitación). Si no queda nadie, la sala se cierra.
create or replace function public.leave_room(room_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  update public.pomodoro_room_members m set status = 'left'
   where m.room_id = leave_room.room_id and m.user_id = auth.uid();
  perform private.room_close_if_empty(leave_room.room_id);
end $$;

-- Latido cada ~3 s: marca que sigo conectada, guarda los accesorios de mi Arvis y devuelve el estado.
create or replace function public.room_sync(room_id uuid, arvis jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  st text;
begin
  if me is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  select m.status into st from public.pomodoro_room_members m
   where m.room_id = room_sync.room_id and m.user_id = me;
  if st is distinct from 'joined' then
    raise exception 'Ya no estás en esta sala.' using errcode = '22023';
  end if;
  update public.pomodoro_room_members m
     set last_seen = now(), arvis = private.room_clean_arvis(room_sync.arvis)
   where m.room_id = room_sync.room_id and m.user_id = me;
  return private.room_state(room_sync.room_id);
end $$;

-- Iniciar, pausar, reanudar, saltar fase o reiniciar. Cualquier participante conectado puede hacerlo.
-- La hora de término la calcula el servidor con now(): no depende del reloj de cada celular.
create or replace function public.room_control(room_id uuid, action text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r public.pomodoro_rooms%rowtype;
  nxt text;
begin
  if me is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  if action is null or action not in ('start', 'pause', 'resume', 'skip', 'reset') then
    raise exception 'Acción no válida.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.pomodoro_room_members m
                  where m.room_id = room_control.room_id and m.user_id = me and m.status = 'joined') then
    raise exception 'Ya no estás en esta sala.' using errcode = '22023';
  end if;
  select * into r from public.pomodoro_rooms x where x.id = room_control.room_id for update;
  if r.status <> 'open' then raise exception 'Esa sala ya terminó.' using errcode = '22023'; end if;

  if action in ('start', 'resume') then
    if not r.running then
      r.ends_at := now() + make_interval(secs => greatest(r.left_ms, 1000) / 1000.0);
      r.running := true;
    end if;
  elsif action = 'pause' then
    if r.running then
      r.left_ms := greatest(0, (extract(epoch from (r.ends_at - now())) * 1000)::int);
      r.ends_at := null;
      r.running := false;
    end if;
  elsif action = 'skip' then
    nxt := case when r.phase = 'focus' then 'short' else 'focus' end;
    r.phase := nxt;
    r.left_ms := private.room_phase_ms(r, nxt);
    r.ends_at := case when r.running then now() + make_interval(secs => r.left_ms / 1000.0) else null end;
  else -- reset
    r.left_ms := private.room_phase_ms(r, r.phase);
    r.ends_at := null;
    r.running := false;
  end if;

  update public.pomodoro_rooms x
     set phase = r.phase, running = r.running, ends_at = r.ends_at, left_ms = r.left_ms,
         last_action = room_control.action, last_actor = me, updated_at = now()
   where x.id = r.id;
  update public.pomodoro_room_members m set last_seen = now()
   where m.room_id = r.id and m.user_id = me;
  return private.room_state(r.id);
end $$;

-- Pasar a la siguiente fase cuando el reloj llega a 0. Es idempotente: si varias personas lo llaman
-- a la vez, solo avanza la primera (las demás ya no coinciden en fase/ciclo). La siguiente fase
-- parte sola, igual que el pomodoro individual. Si nadie avanzó por más de 2 minutos (todos se
-- fueron), la sala queda en pausa al comienzo de la siguiente fase en vez de seguir corriendo.
create or replace function public.room_advance(room_id uuid, expected_phase text, expected_cycle int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r public.pomodoro_rooms%rowtype;
  late boolean;
begin
  if me is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  if not exists (select 1 from public.pomodoro_room_members m
                  where m.room_id = room_advance.room_id and m.user_id = me and m.status = 'joined') then
    raise exception 'Ya no estás en esta sala.' using errcode = '22023';
  end if;
  select * into r from public.pomodoro_rooms x where x.id = room_advance.room_id for update;
  if r.status = 'open' and r.running and r.ends_at is not null and r.ends_at <= now()
     and r.phase = expected_phase and r.cycle = expected_cycle then
    late := now() - r.ends_at > interval '2 minutes';
    if r.phase = 'focus' then
      r.cycle := r.cycle + 1;
      r.phase := case when r.cycle % r.long_every = 0 then 'long' else 'short' end;
    else
      r.phase := 'focus';
    end if;
    r.left_ms := private.room_phase_ms(r, r.phase);
    update public.pomodoro_rooms x
       set phase = r.phase, cycle = r.cycle, left_ms = r.left_ms,
           running = not late,
           ends_at = case when late then null else now() + make_interval(secs => r.left_ms / 1000.0) end,
           last_action = case when late then 'auto_pause' else 'advance' end,
           last_actor = null, updated_at = now()
     where x.id = r.id;
  end if;
  return private.room_state(r.id);
end $$;

-- Mis salas: invitaciones pendientes (con el nombre de quien invita) y la sala en la que estoy.
create or replace function public.my_rooms()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  return jsonb_build_object(
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object(
          'room_id', r.id, 'host', r.host, 'host_name', p.display_name, 'title', r.title,
          'course_name', r.course_name, 'invited_at', m.invited_at)
        order by m.invited_at desc)
      from public.pomodoro_room_members m
      join public.pomodoro_rooms r on r.id = m.room_id
      join public.profiles p on p.id = r.host
      where m.user_id = me and m.status = 'invited' and r.status = 'open'
        and not private.room_is_stale(r.id)), '[]'::jsonb),
    'current', (
      select r.id from public.pomodoro_room_members m
      join public.pomodoro_rooms r on r.id = m.room_id
      where m.user_id = me and m.status = 'joined' and r.status = 'open'
      order by m.last_seen desc nulls last limit 1));
end $$;

-- Terminar la sala para todos (solo quien la creó).
create or replace function public.close_room(room_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '28000'; end if;
  update public.pomodoro_rooms r set status = 'closed', running = false, ends_at = null, updated_at = now()
   where r.id = close_room.room_id and r.host = auth.uid();
  if not found then raise exception 'Solo quien creó la sala puede terminarla.' using errcode = '22023'; end if;
end $$;

revoke all on function public.create_pomodoro_room(text, text, int, int, int, int, uuid[]) from public, anon;
revoke all on function public.join_room(uuid) from public, anon;
revoke all on function public.leave_room(uuid) from public, anon;
revoke all on function public.room_sync(uuid, jsonb) from public, anon;
revoke all on function public.room_control(uuid, text) from public, anon;
revoke all on function public.room_advance(uuid, text, int) from public, anon;
revoke all on function public.my_rooms() from public, anon;
revoke all on function public.close_room(uuid) from public, anon;
grant execute on function public.create_pomodoro_room(text, text, int, int, int, int, uuid[]) to authenticated;
grant execute on function public.join_room(uuid) to authenticated;
grant execute on function public.leave_room(uuid) to authenticated;
grant execute on function public.room_sync(uuid, jsonb) to authenticated;
grant execute on function public.room_control(uuid, text) to authenticated;
grant execute on function public.room_advance(uuid, text, int) to authenticated;
grant execute on function public.my_rooms() to authenticated;
grant execute on function public.close_room(uuid) to authenticated;

-- ===================== Métricas de uso anónimas y comentarios =====================
-- Ambas cosas son opcionales y están apagadas por defecto en la app. El anon_id es
-- aleatorio y no existe ninguna columna que lo relacione con auth.users ni con perfiles.

create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  anon_id text not null check (char_length(anon_id) between 10 and 80),
  evento text not null check (evento in (
    'app_abierta', 'seccion_vista', 'pomodoro_completado', 'flashcards_repasadas',
    'certamen_activado', 'ics_importado', 'syllabus_importado', 'notas_calculadas',
    'amigo_agregado', 'modo_elegido')),
  seccion text check (seccion is null or char_length(seccion) between 1 and 80),
  dia date not null,
  university text check (university is null or char_length(university) between 1 and 80),
  career text check (career is null or char_length(career) between 1 and 80),
  app_version text not null check (char_length(app_version) between 1 and 20),
  created_at timestamptz not null default now()
);
comment on table public.usage_events is 'Eventos anónimos permitidos. Sin hora, sin correos, sin bienestar y sin notas.';

create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  dia date not null,
  tipo text not null check (tipo in ('idea', 'problema', 'otro')),
  mensaje text not null check (char_length(mensaje) between 1 and 1000),
  university text check (university is null or char_length(university) between 1 and 80),
  career text check (career is null or char_length(career) between 1 and 80),
  app_version text not null check (char_length(app_version) between 1 and 20),
  created_at timestamptz not null default now()
);
comment on table public.feedback is 'Comentarios opcionales. No se ligan a cuentas y no incluyen datos de bienestar.';

alter table public.usage_events enable row level security;
alter table public.feedback enable row level security;
revoke all on public.usage_events from public, anon, authenticated;
revoke all on public.feedback from public, anon, authenticated;

drop policy if exists usage_events_insert on public.usage_events;
create policy usage_events_insert on public.usage_events for insert to anon, authenticated with check (true);
drop policy if exists usage_events_service_select on public.usage_events;
create policy usage_events_service_select on public.usage_events for select to service_role using (true);
grant insert on public.usage_events to anon, authenticated;
grant select on public.usage_events to service_role;

drop policy if exists feedback_insert on public.feedback;
create policy feedback_insert on public.feedback for insert to anon, authenticated with check (true);
drop policy if exists feedback_service_select on public.feedback;
create policy feedback_service_select on public.feedback for select to service_role using (true);
grant insert on public.feedback to anon, authenticated;
grant select on public.feedback to service_role;

create index if not exists usage_events_dia_idx on public.usage_events (dia);
create index if not exists usage_events_anon_idx on public.usage_events (anon_id);
create index if not exists feedback_dia_idx on public.feedback (dia);

-- Vista agregada para el panel interno: una fila por semana, evento y universidad.
-- usuarios_unicos cuenta IDs anónimos distintos (no cuentas ni correos).
drop view if exists public.usage_events_weekly;
create view public.usage_events_weekly as
select date_trunc('week', u.dia::timestamp)::date as semana,
       u.evento,
       coalesce(u.university, '(sin universidad)') as university,
       count(distinct u.anon_id) as usuarios_unicos,
       count(*) as eventos
from public.usage_events u
group by 1, 2, 3;
comment on view public.usage_events_weekly is 'Usuarios únicos por semana, evento y universidad (solo service_role).';
revoke all on public.usage_events_weekly from public, anon, authenticated;
grant select on public.usage_events_weekly to service_role;

-- ===================== Chat de Arvis con IA real (modo Personal) =====================
-- Cupo diario de mensajes por usuario. Solo lo usa la Edge Function "arvis-chat" con la service_role:
-- RLS activado y sin políticas, así que la app (anon/authenticated) no puede leerla ni escribirla.
-- No guarda mensajes ni datos de la conversación: solo cuántos mensajes usó cada cuenta por día.
-- Si ya ejecutaste el resto del archivo, basta con pegar desde aquí hasta el final en el SQL Editor.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  dia date not null,
  usados int not null default 0 check (usados >= 0),
  primary key (user_id, dia)
);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from public, anon, authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;

-- Suma 1 al cupo de hoy si queda espacio. Devuelve true si se pudo (y el mensaje sigue), false si ya llegó al límite.
create or replace function public.ai_usage_consumir(p_user uuid, p_dia date, p_limite int)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.ai_usage (user_id, dia, usados) values (p_user, p_dia, 1)
  on conflict (user_id, dia) do update set usados = public.ai_usage.usados + 1
    where public.ai_usage.usados < p_limite
  returning usados into n;
  delete from public.ai_usage where dia < p_dia - 7;
  return n is not null;
end $$;
revoke all on function public.ai_usage_consumir(uuid, date, int) from public, anon, authenticated;
grant execute on function public.ai_usage_consumir(uuid, date, int) to service_role;
