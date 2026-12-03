-- Run this complete file once in the Supabase SQL Editor for a new project.
-- Do not run it again on a database that already contains live project data.

create table if not exists public.portfolio_projects (
  project_id bigint primary key check (project_id > 0),
  name text not null check (length(trim(name)) > 0),
  land_area numeric check (land_area is null or land_area >= 0),
  floors integer check (floors is null or floors >= 0),
  building_area numeric check (building_area is null or building_area >= 0),
  contract_value numeric check (contract_value is null or contract_value >= 0),
  construction_cost numeric check (construction_cost is null or construction_cost >= 0),
  progress numeric check (progress is null or progress >= 0),
  additional_disclosure numeric,
  source_row integer check (source_row is null or source_row > 0),
  version integer not null default 1 check (version > 0)
);

create table if not exists public.portfolio_meta (
  key text primary key,
  value bigint not null
);
insert into public.portfolio_meta(key, value) values ('revision', 0) on conflict (key) do nothing;

alter table public.portfolio_projects enable row level security;
alter table public.portfolio_meta enable row level security;
revoke all on public.portfolio_projects, public.portfolio_meta from anon, authenticated;
grant all on public.portfolio_projects, public.portfolio_meta to service_role;

create or replace function public.portfolio_project(p_id bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'projectId', project_id, 'name', name, 'landArea', land_area, 'floors', floors,
    'buildingArea', building_area, 'contractValue', contract_value,
    'constructionCost', construction_cost, 'progress', progress,
    'additionalDisclosure', additional_disclosure, 'sourceRow', source_row, 'version', version
  ) from public.portfolio_projects where project_id = p_id;
$$;

create or replace function public.portfolio_state()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'revision', (select value from public.portfolio_meta where key = 'revision'),
    'projects', coalesce((
      select jsonb_agg(public.portfolio_project(project_id) order by project_id)
      from public.portfolio_projects
    ), '[]'::jsonb)
  );
$$;

create or replace function public.portfolio_create_project(p_project jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_id bigint; v_revision bigint;
begin
  insert into public.portfolio_projects(
    project_id, name, land_area, floors, building_area, contract_value,
    construction_cost, progress, additional_disclosure, source_row, version
  ) values (
    (p_project->>'projectId')::bigint, trim(p_project->>'name'),
    nullif(p_project->>'landArea','')::numeric, nullif(p_project->>'floors','')::integer,
    nullif(p_project->>'buildingArea','')::numeric, nullif(p_project->>'contractValue','')::numeric,
    nullif(p_project->>'constructionCost','')::numeric, nullif(p_project->>'progress','')::numeric,
    nullif(p_project->>'additionalDisclosure','')::numeric, nullif(p_project->>'sourceRow','')::integer, 1
  ) returning project_id into v_id;
  update public.portfolio_meta set value = value + 1 where key = 'revision' returning value into v_revision;
  return jsonb_build_object('status', 201, 'revision', v_revision, 'project', public.portfolio_project(v_id));
exception
  when unique_violation then return jsonb_build_object('ok', false, 'httpStatus', 409, 'error', 'رقم المشروع مستخدم بالفعل. حدّث اللوحة ثم اختر رقمًا آخر.');
  when check_violation or not_null_violation then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'بيانات المشروع لا تجتاز التحقق.');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'إحدى قيم المشروع غير صالحة.');
end;
$$;

create or replace function public.portfolio_update_project(p_old_id bigint, p_project jsonb, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_version integer; v_new_id bigint; v_revision bigint;
begin
  select version into v_version from public.portfolio_projects where project_id = p_old_id for update;
  if not found then return jsonb_build_object('ok', false, 'httpStatus', 404, 'error', 'لم يعد هذا المشروع موجودًا.'); end if;
  if v_version <> p_expected_version then return jsonb_build_object('ok', false, 'httpStatus', 409, 'error', 'عدّل مستخدم آخر هذا المشروع. حُدّثت القائمة؛ راجع البيانات وأعد الحفظ.'); end if;
  update public.portfolio_projects set
    project_id = (p_project->>'projectId')::bigint,
    name = trim(p_project->>'name'),
    land_area = nullif(p_project->>'landArea','')::numeric,
    floors = nullif(p_project->>'floors','')::integer,
    building_area = nullif(p_project->>'buildingArea','')::numeric,
    contract_value = nullif(p_project->>'contractValue','')::numeric,
    construction_cost = nullif(p_project->>'constructionCost','')::numeric,
    progress = nullif(p_project->>'progress','')::numeric,
    additional_disclosure = nullif(p_project->>'additionalDisclosure','')::numeric,
    source_row = nullif(p_project->>'sourceRow','')::integer,
    version = version + 1
  where project_id = p_old_id returning project_id into v_new_id;
  update public.portfolio_meta set value = value + 1 where key = 'revision' returning value into v_revision;
  return jsonb_build_object('revision', v_revision, 'project', public.portfolio_project(v_new_id));
exception
  when unique_violation then return jsonb_build_object('ok', false, 'httpStatus', 409, 'error', 'رقم المشروع مستخدم بالفعل.');
  when check_violation or not_null_violation then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'بيانات المشروع لا تجتاز التحقق.');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'إحدى قيم المشروع غير صالحة.');
end;
$$;

create or replace function public.portfolio_delete_project(p_project_id bigint, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_version integer; v_revision bigint;
begin
  select version into v_version from public.portfolio_projects where project_id = p_project_id for update;
  if not found then return jsonb_build_object('ok', false, 'httpStatus', 404, 'error', 'لم يعد هذا المشروع موجودًا.'); end if;
  if v_version <> p_expected_version then return jsonb_build_object('ok', false, 'httpStatus', 409, 'error', 'عدّل مستخدم آخر هذا المشروع. حُدّثت القائمة؛ أعد الحذف إذا لزم.'); end if;
  delete from public.portfolio_projects where project_id = p_project_id;
  update public.portfolio_meta set value = value + 1 where key = 'revision' returning value into v_revision;
  return jsonb_build_object('revision', v_revision);
end;
$$;

create or replace function public.portfolio_import_projects(p_expected_revision bigint, p_projects jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_revision bigint; v_count integer;
begin
  select value into v_revision from public.portfolio_meta where key = 'revision' for update;
  if v_revision <> p_expected_revision then return jsonb_build_object('ok', false, 'httpStatus', 409, 'error', 'تغيرت بيانات الفريق منذ فتح النسخة. حدّث الصفحة ثم أعد الاستيراد إذا لزم.'); end if;
  if jsonb_typeof(p_projects) <> 'array' then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'قائمة المشاريع غير صالحة.'); end if;
  delete from public.portfolio_projects;
  insert into public.portfolio_projects(
    project_id, name, land_area, floors, building_area, contract_value,
    construction_cost, progress, additional_disclosure, source_row, version
  )
  select "projectId", trim(name), "landArea", floors, "buildingArea", "contractValue",
         "constructionCost", progress, "additionalDisclosure", "sourceRow", 1
  from jsonb_to_recordset(p_projects) as p(
    "projectId" bigint, name text, "landArea" numeric, floors integer, "buildingArea" numeric,
    "contractValue" numeric, "constructionCost" numeric, progress numeric,
    "additionalDisclosure" numeric, "sourceRow" integer
  );
  update public.portfolio_meta set value = value + 1 where key = 'revision';
  return public.portfolio_state();
exception
  when unique_violation then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'يوجد رقم مشروع مكرر.');
  when check_violation or not_null_violation then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'قائمة المشاريع تحتوي بيانات غير صالحة.');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok', false, 'httpStatus', 400, 'error', 'قائمة المشاريع تحتوي قيمة غير صالحة.');
end;
$$;

revoke all on function public.portfolio_project(bigint) from public, anon, authenticated;
revoke all on function public.portfolio_state() from public, anon, authenticated;
revoke all on function public.portfolio_create_project(jsonb) from public, anon, authenticated;
revoke all on function public.portfolio_update_project(bigint, jsonb, integer) from public, anon, authenticated;
revoke all on function public.portfolio_delete_project(bigint, integer) from public, anon, authenticated;
revoke all on function public.portfolio_import_projects(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.portfolio_project(bigint) to service_role;
grant execute on function public.portfolio_state() to service_role;
grant execute on function public.portfolio_create_project(jsonb) to service_role;
grant execute on function public.portfolio_update_project(bigint, jsonb, integer) to service_role;
grant execute on function public.portfolio_delete_project(bigint, integer) to service_role;
grant execute on function public.portfolio_import_projects(bigint, jsonb) to service_role;

-- No project/customer records are seeded here. Import a backup from the dashboard after deployment.

notify pgrst, 'reload schema';
