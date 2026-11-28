-- =====================================================================
--  0018 — كاشف الاشتراكات
--  * خدمة مستقلة: جدول subscriptions يلتقط الاشتراكات من المصاريف.
--  * يكتشف: متاجر الاشتراكات المعروفة (Netflix، شاهد، Apple، Claude…)،
--    وأي شيء في فئة «اشتراكات»، وأي مبلغ ثابت يتكرر من نفس المتجر في شهرين.
--  * كل خصم جديد من رسالة البنك يُعكس على اشتراكه: آخر خصم، العدد، الموعد القادم.
--  * إذا تغيّر السعر ينبّه، وإذا الاشتراك مربوط بالثابتة يعلّم الشهر مدفوعاً
--    (فما يتكرر المصروف ولا يجيك تذكير على شيء انخصم).
-- =====================================================================

create table if not exists public.subscriptions (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households(id) on delete cascade,
  merchant_key   text not null,               -- subscription_key للاسم في رسالة البنك
  name           text not null check (char_length(trim(name)) between 1 and 60),
  amount         bigint not null check (amount > 0),   -- آخر سعر بالهللة (ر.س)
  prev_amount    bigint,                       -- السعر قبل آخر تغيير
  currency       char(3),                      -- العملة الأصلية إن كانت أجنبية
  orig_amount    bigint,
  category_id    uuid references public.categories(id) on delete set null,
  status         text not null default 'suggested' check (status in ('suggested', 'active', 'dismissed')),
  reason         text not null default 'known' check (reason in ('known', 'category', 'repeat', 'manual')),
  first_charged  date not null,
  last_charged   date not null,
  charges        int  not null default 1,
  day_of_month   smallint check (day_of_month between 1 and 31),
  recurring_id   uuid references public.recurring_expenses(id) on delete set null,
  price_changed_at date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
-- اشتراك واحد لكل متجر وسعر تقريبي (Apple عنده أكثر من اشتراك بأسعار مختلفة)
create index if not exists subscriptions_merchant_idx on public.subscriptions (household_id, merchant_key);

create trigger subscriptions_lock before update on public.subscriptions
for each row execute function public.lock_household_id();
create or replace function public.subscriptions_touch()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger subscriptions_touch before update on public.subscriptions
for each row execute function public.subscriptions_touch();

alter table public.subscriptions enable row level security;
create policy subscriptions_all on public.subscriptions for all to authenticated
  using (public.is_member(household_id)) with check (public.is_member(household_id));

alter publication supabase_realtime add table public.subscriptions;

-- نوع إشعار جديد
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'sms_added', 'family_expense', 'budget', 'recurring_due', 'month_summary',
  'sms_failed', 'trip', 'renewal', 'duplicate', 'daily', 'test', 'subscription'));

-- ---------------------------------------------------------------------
-- متاجر الاشتراكات المعروفة: يرجع الاسم المعروض أو null
-- الأسماء في رسائل البنك مقطوعة (Netfli، Hungersta) فنطابق من البداية
-- ---------------------------------------------------------------------
create or replace function public.known_subscription(p_key text)
returns text language sql immutable as $$
  select case
    when p_key ~ '^netfl'                         then 'Netflix'
    when p_key ~ '^(mbc|shahid|شاهد)'             then 'شاهد MBC'
    when p_key ~ '^(anthropic|claude)'            then 'Claude'
    when p_key ~ '^(openai|chatgpt)'              then 'ChatGPT'
    when p_key ~ '^(apple|itunes|icloud)'         then 'Apple'
    when p_key ~ '^spotif'                        then 'Spotify'
    when p_key ~ '^anghami|^انغامي'               then 'أنغامي'
    when p_key ~ '^(youtube|google)'              then 'Google / YouTube'
    when p_key ~ '^(osn|starz|disney|tod |tod$)'  then initcap(split_part(p_key, ' ', 1))
    when p_key ~ '^(microsoft|xbox|adobe|canva|playstation|psn|nintendo)' then initcap(split_part(p_key, ' ', 1))
    when p_key ~ '^(amazon prime|prime video)'    then 'Amazon Prime'
    when p_key ~ '^(stc tv|stctv|jawwy)'          then 'STC tv'
    else null end;
$$;

-- السعران «نفس الاشتراك» إذا الفرق ٥٪ أو أقل
create or replace function public.same_price(a bigint, b bigint)
returns boolean language sql immutable as $$
  select abs(a - b) <= greatest(100, round(greatest(a, b) * 0.05));
$$;

-- مفتاح الاشتراك: المتاجر المعروفة تتوحد باسمها (Netfli = NETFLIX.COM = Netflix)
create or replace function public.subscription_key(p_merchant text)
returns text language sql immutable as $$
  select coalesce('k:' || lower(public.known_subscription(public.normalize_merchant(p_merchant))),
                  public.normalize_merchant(p_merchant));
$$;

-- أقصى مبلغ نعتبره اشتراكاً (ما نخلط شراء جوال من Apple باشتراك)
create or replace function public.subscription_max()
returns bigint language sql immutable as $$ select 50000::bigint $$;  -- 500 ر.س

-- كل خصم مربوط باشتراكه (مرة واحدة لكل مصروف، فالفحص يقدر يتكرر بأمان)
create table if not exists public.subscription_charges (
  expense_id      uuid primary key references public.expenses(id) on delete cascade,
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  household_id    uuid not null references public.households(id) on delete cascade,
  amount          bigint not null,
  charged_on      date not null
);
create index if not exists subscription_charges_sub_idx on public.subscription_charges (subscription_id, charged_on);
alter table public.subscription_charges enable row level security;
create policy subscription_charges_read on public.subscription_charges for select to authenticated
  using (public.is_member(household_id));

-- يعيد حساب ملخص الاشتراك من خصوماته
create or replace function public.refresh_subscription(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_last record;
  v_prev bigint;
  v_prev_date date;
begin
  select c.amount, c.charged_on, x.original_currency, x.original_amount into v_last
    from subscription_charges c join expenses x on x.id = c.expense_id
   where c.subscription_id = p_id order by c.charged_on desc, x.created_at desc limit 1;
  if v_last is null then
    delete from subscriptions where id = p_id and status = 'suggested' and reason <> 'manual';
    return;
  end if;
  -- آخر سعر مختلف قبل السعر الحالي
  select c.amount, c.charged_on into v_prev, v_prev_date from subscription_charges c
   where c.subscription_id = p_id and not same_price(c.amount, v_last.amount)
   order by c.charged_on desc limit 1;
  update subscriptions s set
    amount        = v_last.amount,
    currency      = v_last.original_currency,
    orig_amount   = v_last.original_amount,
    last_charged  = v_last.charged_on,
    day_of_month  = extract(day from v_last.charged_on),
    first_charged = (select min(charged_on) from subscription_charges where subscription_id = p_id),
    charges       = (select count(distinct date_trunc('month', charged_on)) from subscription_charges where subscription_id = p_id),
    prev_amount   = v_prev,
    price_changed_at = case when v_prev is null then null else
      (select min(charged_on) from subscription_charges where subscription_id = p_id and charged_on > v_prev_date) end
  where s.id = p_id;
end $$;
revoke all on function public.refresh_subscription(uuid) from public, anon, authenticated;

create or replace function public.subscription_charge_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform refresh_subscription(old.subscription_id);
  return null;
end $$;
drop trigger if exists subscription_charges_del on public.subscription_charges;
create trigger subscription_charges_del after delete on public.subscription_charges
for each row execute function public.subscription_charge_deleted();

-- ---------------------------------------------------------------------
-- يعكس مصروفاً واحداً على الاشتراكات (يُستدعى من الـ trigger ومن الفحص)
-- ---------------------------------------------------------------------
create or replace function public.track_subscription_charge(e public.expenses, p_notify boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_key    text := subscription_key(e.merchant);
  v_known  text;
  v_cat    text;
  v_reason text;
  v_n      int;
  v_prev   uuid;
  s        subscriptions;
  v_old    bigint;
  v_latest boolean;
begin
  if v_key is null or e.amount is null or e.amount <= 0 or e.amount > subscription_max() or e.trip_id is not null then return null; end if;
  if exists (select 1 from subscription_charges where expense_id = e.id) then return null; end if;

  -- اشتراك موجود بنفس السعر تقريباً
  select * into s from subscriptions
   where household_id = e.household_id and merchant_key = v_key and same_price(amount, e.amount)
   order by abs(amount - e.amount) limit 1;

  -- ما في بنفس السعر، بس في اشتراك واحد لهالمتجر → غالباً السعر تغيّر
  if s.id is null then
    select count(*) into v_n from subscriptions where household_id = e.household_id and merchant_key = v_key;
    if v_n = 1 then
      select * into s from subscriptions where household_id = e.household_id and merchant_key = v_key;
      -- فرق كبير جداً (أكثر من الضعف) = شراء عادي من نفس المتجر، مو تغيير سعر
      if e.amount > s.amount * 2 or e.amount * 2 < s.amount then s := null; end if;
    end if;
  end if;

  if s.id is not null then
    v_old := s.amount;
    v_latest := e.expense_date >= s.last_charged;
    insert into subscription_charges values (e.id, s.id, e.household_id, e.amount, e.expense_date);
    perform refresh_subscription(s.id);

    -- الفواتير المتغيرة (كهرباء، جوال) ما ننبه عليها إلا إذا أكّدتها كاشتراك
    if v_latest and not same_price(v_old, e.amount) and p_notify
       and (s.status = 'active' or (s.status = 'suggested' and s.reason in ('known', 'repeat'))) then
      perform notify(e.household_id, null, 'subscription',
        case when e.amount > v_old then 'زاد سعر ' else 'نزل سعر ' end || s.name,
        format('صار %s ر.س بدل %s ر.س', to_char(e.amount / 100.0, 'FM999G990D00'), to_char(v_old / 100.0, 'FM999G990D00')),
        jsonb_build_object('url', '#/subscriptions', 'subscription_id', s.id),
        'sub-price-' || e.id);
    end if;

    -- مربوط بالثابتة → نعلّم الشهر مدفوعاً بهالمصروف (فما يجيك تذكير ولا يتكرر)
    if s.recurring_id is not null and s.status = 'active' then
      update expenses x set recurring_id = s.recurring_id, recurring_period = date_trunc('month', e.expense_date)::date
       where x.id = e.id and x.recurring_id is null
         and not exists (select 1 from expenses y where y.recurring_id = s.recurring_id
                           and y.recurring_period = date_trunc('month', e.expense_date)::date);
    end if;
    return s.id;
  end if;

  -- اشتراك جديد؟
  v_known := known_subscription(normalize_merchant(e.merchant));
  select name into v_cat from categories where id = e.category_id;
  v_reason := case when v_known is not null then 'known' when v_cat ilike '%اشتراك%' then 'category' end;

  if v_reason is null then
    -- نفس المتجر بنفس السعر قبل شهر تقريباً (٢٥–٣٨ يوم) = يتكرر شهرياً
    select p.id into v_prev from expenses p
     where p.household_id = e.household_id and p.id <> e.id and p.trip_id is null
       and subscription_key(p.merchant) = v_key and same_price(p.amount, e.amount)
       and abs(e.expense_date - p.expense_date) between 25 and 38
       and not exists (select 1 from subscription_charges c where c.expense_id = p.id)
     limit 1;
    if v_prev is null then return null; end if;
    v_reason := 'repeat';
  end if;

  insert into subscriptions (household_id, merchant_key, name, amount, category_id, reason, first_charged, last_charged)
  values (e.household_id, v_key, left(coalesce(v_known, initcap(v_key)), 60), e.amount, e.category_id, v_reason,
          e.expense_date, e.expense_date)
  returning * into s;
  insert into subscription_charges values (e.id, s.id, e.household_id, e.amount, e.expense_date);
  if v_prev is not null then
    insert into subscription_charges select p.id, s.id, p.household_id, p.amount, p.expense_date from expenses p where p.id = v_prev;
  end if;
  perform refresh_subscription(s.id);

  if p_notify then
    perform notify(e.household_id, null, 'subscription', 'لقينا اشتراك: ' || s.name,
      format('%s ر.س كل شهر. تبي نضيفه للثابتة؟', to_char(e.amount / 100.0, 'FM999G990D00')),
      jsonb_build_object('url', '#/subscriptions', 'subscription_id', s.id), 'sub-new-' || s.id);
  end if;
  return s.id;
end $$;
revoke all on function public.track_subscription_charge(public.expenses, boolean) from public, anon, authenticated;

-- كل مصروف جديد بعد ما تكتمل الـ triggers الأخرى
create or replace function public.subscription_on_expense()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.recurring_id is null and new.merchant is not null then
    perform track_subscription_charge(new, true);
  end if;
  return null;
end $$;
drop trigger if exists exp_subscription on public.expenses;
create trigger exp_subscription after insert on public.expenses
for each row execute function public.subscription_on_expense();

-- ---------------------------------------------------------------------
-- فحص الشهر الحالي والسابق (زر «افحص» في الصفحة، ويشتغل مرة عند التثبيت)
-- ---------------------------------------------------------------------
create or replace function public.scan_subscriptions(p_household uuid default null, p_from date default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_household uuid := coalesce(p_household, (select household_id from household_members where user_id = auth.uid()));
  v_from date := coalesce(p_from, (date_trunc('month', current_date) - interval '1 month')::date);
  v_before int;
  e expenses;
begin
  if v_household is null then raise exception 'not in a household'; end if;
  if p_household is not null and auth.uid() is not null and not is_member(p_household) then
    raise exception 'not allowed';
  end if;
  select count(*) into v_before from subscriptions where household_id = v_household;
  for e in select * from expenses
            where household_id = v_household and expense_date >= v_from
              and merchant is not null and recurring_id is null
            order by expense_date, created_at loop
    perform track_subscription_charge(e, false);
  end loop;
  return (select count(*) from subscriptions where household_id = v_household) - v_before;
end $$;
revoke all on function public.scan_subscriptions(uuid, date) from public, anon;
grant execute on function public.scan_subscriptions(uuid, date) to authenticated;

-- ---------------------------------------------------------------------
-- «أضفه للثابتة»: ينشئ مصروفاً ثابتاً ويربطه، ويعلّم الشهور اللي انخصمت مدفوعة
-- ---------------------------------------------------------------------
create or replace function public.subscription_to_recurring(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  s     subscriptions;
  v_rec uuid;
  v_cat uuid;
begin
  select * into s from subscriptions where id = p_id;
  if s.id is null or not is_member(s.household_id) then raise exception 'subscription not found'; end if;

  if s.recurring_id is null then
    -- فئة الاشتراك، وإلا فئة «اشتراكات»، وإلا أول فئة
    v_cat := coalesce(
      (select id from categories where id = s.category_id),
      (select id from categories where household_id = s.household_id and name ilike '%اشتراك%' order by sort_order limit 1),
      (select id from categories where household_id = s.household_id order by sort_order limit 1));
    insert into recurring_expenses (household_id, category_id, name, amount, day_of_month, start_month, created_by)
    values (s.household_id, v_cat, s.name, s.amount, least(coalesce(s.day_of_month, 1), 28),
            date_trunc('month', s.first_charged)::date, coalesce(auth.uid(),
              (select user_id from household_members where household_id = s.household_id and role = 'owner' limit 1)))
    returning id into v_rec;
  else
    v_rec := s.recurring_id;
  end if;
  update subscriptions set recurring_id = v_rec, status = 'active' where id = s.id;

  -- خصومات هالاشتراك السابقة تُحسب دفعات للثابتة (شهر واحد = دفعة واحدة)
  update expenses x set recurring_id = v_rec, recurring_period = date_trunc('month', x.expense_date)::date
    from (select distinct on (date_trunc('month', c.charged_on)) c.expense_id
            from subscription_charges c
           where c.subscription_id = s.id
           order by date_trunc('month', c.charged_on), c.charged_on) pick
   where x.id = pick.expense_id and x.recurring_id is null
     and not exists (select 1 from expenses y where y.recurring_id = v_rec
                       and y.recurring_period = date_trunc('month', x.expense_date)::date);
  return v_rec;
end $$;
revoke all on function public.subscription_to_recurring(uuid) from public, anon;
grant execute on function public.subscription_to_recurring(uuid) to authenticated;

-- الفحص الأول لكل بيت موجود
do $$
declare h uuid;
begin
  for h in select id from households loop
    perform public.scan_subscriptions(h, (date_trunc('month', current_date) - interval '1 month')::date);
  end loop;
end $$;
