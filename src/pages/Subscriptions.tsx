import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  ArrowDown, ArrowUp, ArrowsClockwise, CheckCircle, Repeat, Sparkle, Warning, X,
} from '@phosphor-icons/react';
import {
  Button, ConfirmButton, EmptyState, Field, Money, PageHeader, SectionTitle, Sheet, Spinner, Stagger, StaggerItem, cx,
} from '../components/ui';
import {
  useScanSubscriptions, useSubscriptions, useSubscriptionToRecurring, useUpdateSubscription,
} from '../hooks/queries';
import { formatDayShort, todayISO } from '../lib/dates';
import type { ISODate, Subscription } from '../lib/types';

/** تاريخ الخصم القادم المتوقع: نفس اليوم من الشهر اللي بعده */
function nextCharge(last: ISODate): ISODate {
  const [y, m, d] = last.split('-').map(Number) as [number, number, number];
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, dim)).padStart(2, '0')}`;
}
const daysBetween = (a: ISODate, b: ISODate) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

const REASON: Record<Subscription['reason'], string> = {
  known: 'متجر اشتراكات معروف',
  category: 'مسجّل في فئة الاشتراكات',
  repeat: 'نفس المبلغ يتكرر كل شهر',
  manual: 'أضفته بنفسك',
};

/** لون ثابت لكل اشتراك من اسمه */
const BRAND: Record<string, string> = {
  Netflix: '#E50914', 'شاهد MBC': '#00B3A6', Claude: '#D97757', ChatGPT: '#10A37F', Apple: '#121714',
  Spotify: '#1DB954', 'أنغامي': '#7B2CBF', 'Google / YouTube': '#FF0033', 'Amazon Prime': '#00A8E1',
};
function tint(name: string) {
  if (BRAND[name]) return BRAND[name];
  const palette = ['#0C7A57', '#2563EB', '#7C3AED', '#C2410C', '#0891B2', '#DB2777'];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length]!;
}

function Avatar({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  const c = tint(name);
  return (
    <span className={cx('flex shrink-0 items-center justify-center font-semibold text-white',
      size === 'lg' ? 'size-14 rounded-[18px] text-[22px]' : 'size-11 rounded-[14px] text-[17px]')}
      style={{ background: c }}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

export default function SubscriptionsPage() {
  const today = todayISO();
  const { data = [], isPending } = useSubscriptions();
  const scan = useScanSubscriptions();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);

  const suggested = data.filter((s) => s.status === 'suggested');
  const active = data.filter((s) => s.status === 'active');
  const dismissed = data.filter((s) => s.status === 'dismissed');
  const live = [...active, ...suggested];
  const monthly = live.reduce((t, s) => t + s.amount, 0);
  const opened = data.find((s) => s.id === openId);

  return (
    <div className="space-y-6">
      <PageHeader title="الاشتراكات"
        subtitle="نلقطها من رسائل البنك تلقائياً، وننبهك إذا انضاف اشتراك جديد أو تغيّر سعره."
        actions={
          <Button variant="secondary" className="h-10 px-3 text-sm" loading={scan.isPending} onClick={() => scan.mutate()}>
            {!scan.isPending && <ArrowsClockwise className="size-4" weight="bold" />} افحص
          </Button>
        } />

      {isPending ? <Spinner /> : data.length === 0 ? (
        <EmptyState icon={ArrowsClockwise} title="ما لقينا اشتراكات">
          أول ما ينخصم Netflix أو شاهد أو Apple أو أي مبلغ ثابت يتكرر كل شهر، بيطلع هنا.
        </EmptyState>
      ) : (<>
        {/* الملخص */}
        <section className="panel p-5">
          <p className="text-[13px] text-panel-muted">تدفع للاشتراكات كل شهر تقريباً</p>
          <Money value={monthly} className="display mt-2 text-[40px]" />
          <div className="mt-4 flex items-center gap-4 text-[13px] text-panel-muted">
            <span>بالسنة <Money value={monthly * 12} className="font-medium text-panel-ink" decimals="never" /></span>
            <span className="h-3 w-px bg-panel-2" />
            <span><span className="num font-medium text-panel-ink">{live.length}</span> اشتراك</span>
          </div>
        </section>

        {suggested.length > 0 && (
          <section>
            <SectionTitle hint="أكّد اللي فعلاً اشتراك، والباقي اضغط «مو اشتراك»">
              <span className="inline-flex items-center gap-1.5"><Sparkle className="size-4 text-gold" weight="fill" /> لقينا {suggested.length} جديد</span>
            </SectionTitle>
            <Stagger as="ul" className="space-y-3">
              {suggested.map((s) => <StaggerItem as="li" key={s.id}><SuggestionCard s={s} /></StaggerItem>)}
            </Stagger>
          </section>
        )}

        {active.length > 0 && (
          <section>
            <SectionTitle>اشتراكاتك</SectionTitle>
            <ul className="surface divide-y divide-line overflow-hidden">
              {active.map((s) => <SubRow key={s.id} s={s} today={today} onOpen={() => setOpenId(s.id)} />)}
            </ul>
          </section>
        )}

        {dismissed.length > 0 && (
          <button type="button" onClick={() => setShowDismissed(!showDismissed)} className="px-1 text-sm font-medium text-brand">
            {showDismissed ? 'إخفاء' : `مو اشتراكات (${dismissed.length})`}
          </button>
        )}
        {showDismissed && (
          <ul className="surface divide-y divide-line overflow-hidden opacity-70">
            {dismissed.map((s) => <SubRow key={s.id} s={s} today={today} onOpen={() => setOpenId(s.id)} />)}
          </ul>
        )}
      </>)}

      <Sheet open={Boolean(opened)} onOpenChange={(o) => !o && setOpenId(null)} title={opened?.name ?? ''}>
        {opened && <SubDetails key={opened.id} s={opened} today={today} onDone={() => setOpenId(null)} />}
      </Sheet>
    </div>
  );
}

function PriceChange({ s, className }: { s: Subscription; className?: string }) {
  if (!s.prev_amount) return null;
  const up = s.amount > s.prev_amount;
  return (
    <span className={cx('inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
      up ? 'bg-danger-soft text-danger' : 'bg-brand-soft text-brand', className)}>
      {up ? <ArrowUp className="size-3" weight="bold" /> : <ArrowDown className="size-3" weight="bold" />}
      كان <Money value={s.prev_amount} glyph={false} />
    </span>
  );
}

function ForeignAmount({ s }: { s: Subscription }) {
  if (!s.currency || s.currency === 'SAR' || !s.orig_amount) return null;
  return <span dir="ltr" className="num text-[11px] text-muted">{(s.orig_amount / 100).toFixed(2)} {s.currency}</span>;
}

/** اقتراح جديد: ثلاث خيارات واضحة */
function SuggestionCard({ s }: { s: Subscription }) {
  const update = useUpdateSubscription();
  const toRecurring = useSubscriptionToRecurring();
  return (
    <div className="surface p-4">
      <div className="flex items-center gap-3">
        <Avatar name={s.name} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-medium">{s.name}</div>
          <div className="mt-0.5 truncate text-xs text-muted">{REASON[s.reason]} · آخر خصم {formatDayShort(s.last_charged)}</div>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <Money value={s.amount} className="text-[17px] font-semibold" />
          <ForeignAmount s={s} />
        </div>
      </div>
      <p className="mt-3 text-sm text-ink-2">تبي نضيفه للثابتة؟</p>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <Button variant="brand" className="h-10 px-3 text-sm" loading={toRecurring.isPending}
          onClick={() => toRecurring.mutate(s.id)}>
          <Repeat className="size-4" weight="bold" /> أضفه للثابتة
        </Button>
        <Button variant="secondary" className="h-10 px-3 text-sm" disabled={update.isPending}
          onClick={() => update.mutate({ id: s.id, patch: { status: 'active' } })}>
          <CheckCircle className="size-4" weight="bold" /> تابعه بس
        </Button>
      </div>
      <button type="button" disabled={update.isPending}
        onClick={() => update.mutate({ id: s.id, patch: { status: 'dismissed' } })}
        className="press mt-2 flex h-9 w-full items-center justify-center gap-1 rounded-full text-[13px] font-medium text-muted">
        <X className="size-3.5" weight="bold" /> مو اشتراك
      </button>
    </div>
  );
}

function SubRow({ s, today, onOpen }: { s: Subscription; today: ISODate; onOpen: () => void }) {
  const next = nextCharge(s.last_charged);
  const late = s.status === 'active' && daysBetween(next, today) > 5;
  const freshChange = s.price_changed_at && daysBetween(s.price_changed_at, today) <= 60;
  return (
    <li>
      <button type="button" onClick={onOpen} className="tap-row flex w-full items-center gap-3 px-4 py-3.5 text-start">
        <Avatar name={s.name} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-medium">{s.name}</span>
            {s.recurring_id && <Repeat className="size-3.5 shrink-0 text-brand" weight="bold" aria-label="في الثابتة" />}
          </span>
          <span className={cx('mt-0.5 block truncate text-xs', late ? 'text-warn' : 'text-muted')}>
            {s.status === 'dismissed' ? 'مو اشتراك'
              : late ? `ما انخصم من ${formatDayShort(next)}، يمكن انلغى؟`
              : `الخصم القادم ${formatDayShort(next)}`}
          </span>
        </span>
        <span className="flex flex-col items-end gap-1">
          <Money value={s.amount} className="text-[15px] font-semibold" />
          {freshChange ? <PriceChange s={s} /> : <ForeignAmount s={s} />}
        </span>
      </button>
    </li>
  );
}

function SubDetails({ s, today, onDone }: { s: Subscription; today: ISODate; onDone: () => void }) {
  const update = useUpdateSubscription();
  const toRecurring = useSubscriptionToRecurring();
  const [name, setName] = useState(s.name);
  const next = nextCharge(s.last_charged);
  const late = s.status === 'active' && daysBetween(next, today) > 5;

  const rows: [string, ReactNode][] = [
    ['السعر الحالي', <Money key="a" value={s.amount} className="font-medium" />],
    ...(s.prev_amount ? [['السعر قبل', <span key="p" className="flex items-center gap-2"><Money value={s.prev_amount} />{s.price_changed_at && <span className="text-xs text-muted">تغيّر {formatDayShort(s.price_changed_at)}</span>}</span>] as [string, ReactNode]] : []),
    ['أول خصم شفناه', formatDayShort(s.first_charged)],
    ['آخر خصم', formatDayShort(s.last_charged)],
    ['الخصم القادم تقريباً', formatDayShort(next)],
    ['انخصم في', `${s.charges} ${s.charges === 1 ? 'شهر' : s.charges === 2 ? 'شهرين' : 'أشهر'}`],
    ['ليش اعتبرناه اشتراك', REASON[s.reason]],
  ];

  return (
    <div className="space-y-5 pb-4">
      <div className="flex items-center gap-3.5">
        <Avatar name={name || s.name} size="lg" />
        <div className="min-w-0">
          <Money value={s.amount} className="display text-[30px]" />
          <div className="mt-1 text-xs text-muted">كل شهر · بالسنة <Money value={s.amount * 12} decimals="never" /></div>
        </div>
      </div>

      {late && (
        <div className="flex items-start gap-2.5 rounded-2xl bg-warn-soft p-3.5 text-sm text-warn">
          <Warning className="mt-0.5 size-4 shrink-0" weight="fill" />
          ما وصلنا خصم هالاشتراك من {formatDayShort(next)}. إذا ألغيته، اضغط «مو اشتراك» تحت.
        </div>
      )}

      <dl className="surface divide-y divide-line overflow-hidden text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-3 px-4 py-3">
            <dt className="text-muted">{k}</dt><dd className="text-end">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="flex items-end gap-2">
        <Field label="الاسم" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="flex-1" />
        {name.trim() && name.trim() !== s.name && (
          <Button variant="secondary" className="h-12 px-4 text-sm" disabled={update.isPending}
            onClick={() => update.mutate({ id: s.id, patch: { name: name.trim() } })}>حفظ</Button>
        )}
      </div>

      <div className="space-y-2">
        {s.recurring_id ? (
          <Link to="/recurring" className="press flex h-12 items-center justify-center gap-2 rounded-full bg-brand-soft text-[15px] font-medium text-brand">
            <Repeat className="size-4" weight="bold" /> موجود في الثابتة
          </Link>
        ) : s.status !== 'dismissed' && (
          <Button variant="brand" className="w-full" loading={toRecurring.isPending}
            onClick={() => toRecurring.mutate(s.id, { onSuccess: onDone })}>
            <Repeat className="size-4" weight="bold" /> أضفه للثابتة
          </Button>
        )}
        {s.status === 'dismissed' ? (
          <Button variant="secondary" className="w-full" disabled={update.isPending}
            onClick={() => update.mutate({ id: s.id, patch: { status: 'active' } }, { onSuccess: onDone })}>
            رجّعه للاشتراكات
          </Button>
        ) : (
          <ConfirmButton className="w-full" confirmText="متأكد؟ اضغط مرة ثانية"
            onConfirm={() => update.mutate({ id: s.id, patch: { status: 'dismissed' } }, { onSuccess: onDone })}>
            مو اشتراك / ألغيته
          </ConfirmButton>
        )}
      </div>
    </div>
  );
}
