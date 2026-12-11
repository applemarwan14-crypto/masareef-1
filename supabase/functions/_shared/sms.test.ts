import { describe, expect, it } from 'vitest';
import { buildExpense } from './pipeline.ts';
import { findDate, hijriToGregorian, toHijri } from './hijri.ts';
import { parseLocal, prettyMerchant } from './sms-local.ts';
import { maskSensitive, normalizeDigits, quickSkip } from './text.ts';

const CATS = ['البقالة والسوبرماركت', 'المطاعم والمقاهي', 'تطبيقات التوصيل', 'الفواتير والاشتراكات',
  'التسوق والمشتريات', 'مصاريف السيارة', 'مصاريف أخرى'];
const TODAY = '2025-10-29';

describe('normalizeDigits / mask', () => {
  it('converts Arabic digits and thousands separators', () => {
    expect(normalizeDigits('١٬٢٣٤٫٥٠')).toBe('1234.50');
    expect(normalizeDigits('SAR 1,234.56')).toBe('SAR 1234.56');
  });

  it('hides balances, IBANs and long account numbers', () => {
    const m = maskSensitive('مبلغ: 45 ريال\nالرصيد: ١٬٢٣٤٫٥٦ ريال\nAvail Bal: SAR 9,999.00\nحساب 1234567890123');
    expect(m).toContain('مبلغ: 45 ريال');
    expect(m).not.toMatch(/1234\.56|9999/);
    expect(m).toContain('****0123');
    expect(maskSensitive('الرصيد المتاح SAR 500')).toBe('الرصيد المتاح SAR ***');
  });

  it('skips OTP, declined and refunds', () => {
    expect(quickSkip('رمز التحقق 4821 لعملية شراء من AMAZON مبلغ 99 SAR. لا تشارك الرمز')).toBe('رمز تحقق');
    expect(quickSkip('عملية مرفوضة: رصيد غير كاف')).toBe('عملية مرفوضة');
    expect(quickSkip('تم استرداد مبلغ 50 ريال من نون')).toBe('مبلغ مسترد');
    expect(quickSkip('شراء عبر نقاط البيع\nمبلغ: 50 ريال')).toBeNull();
  });
});

describe('parseLocal', () => {
  it('Al Rajhi POS with Apple Pay', () => {
    const p = parseLocal('شراء عبر نقاط البيع\nبطاقة: 4321;مدى-أبل باي\nمن: DANUBE CO\nمبلغ: SAR 125.50\nفي: 25-10-29 14:22', CATS, TODAY);
    expect(p).toMatchObject({
      kind: 'purchase', amount: 125.5, currency: 'SAR', merchant: 'الدانوب', card_last4: '4321',
      payment_method: 'apple_pay', country: 'SA', category: 'البقالة والسوبرماركت', date: '2025-10-29',
    });
  });

  it('international online purchase with SAR equivalent', () => {
    const p = parseLocal('شراء إنترنت دولي\nبطاقة:**4321 ائتمانية\nمن:AMAZON.COM\nمبلغ:USD 25.00\nبسعر:SAR 93.75\nدولة:USA\n29/10/25 10:12', CATS, TODAY);
    expect(p).toMatchObject({
      kind: 'purchase', amount: 25, currency: 'USD', sar_amount: 93.75, merchant: 'أمازون',
      card_last4: '4321', card_type: 'credit', payment_method: 'online', country: 'US', date: '2025-10-29',
    });
  });

  it('foreign POS in Turkey (COUNTRY is not a currency)', () => {
    const p = parseLocal('شراء دولي\nبطاقة ائتمانية: **4321\nمن: STARBUCKS ISTANBUL\nمبلغ: 120.00 TRY\nدولة: TUR', CATS, TODAY);
    expect(p).toMatchObject({ amount: 120, currency: 'TRY', country: 'TR', merchant: 'ستاربكس', category: 'المطاعم والمقاهي' });
  });

  it('ignores balance amounts', () => {
    const p = parseLocal(maskSensitive('شراء\nبطاقة مدى *1234\nلدى: HUNGERSTATION\nمبلغ: 45.00 ريال\nالرصيد: 1,234.56 ريال'), CATS, TODAY);
    expect(p).toMatchObject({ amount: 45, merchant: 'هنقرستيشن', category: 'تطبيقات التوصيل', card_type: 'mada' });
  });

  it('English POS', () => {
    const p = parseLocal('PoS Purchase\nAmount: SAR 83.78\nCard: **5566\nAt: NOON.COM\nDate: 2025-10-29', CATS, TODAY);
    expect(p).toMatchObject({ kind: 'purchase', amount: 83.78, merchant: 'نون', card_last4: '5566', date: '2025-10-29' });
  });

  it('SADAD bill, ATM and deposit', () => {
    expect(parseLocal('سداد فاتورة\nالمفوتر: شركة الكهرباء\nمبلغ: 350 ريال', CATS, TODAY))
      .toMatchObject({ kind: 'bill', amount: 350, payment_method: 'sadad', category: 'الفواتير والاشتراكات' });
    expect(parseLocal('سحب صراف\nمبلغ: 500 ريال\nبطاقة: 1234', CATS, TODAY))
      .toMatchObject({ kind: 'withdrawal', amount: 500, merchant: 'سحب نقدي', payment_method: 'atm' });
    expect(parseLocal('إيداع راتب\nمبلغ: 15,000 ريال', CATS, TODAY).kind).toBe('deposit');
  });

  it('Absher renewal with Hijri date', () => {
    const p = parseLocal('عزيزي المواطن، نود إشعارك بأن رخصة القيادة الخاصة بكم ستنتهي بتاريخ 1447/09/01هـ. للتجديد عبر أبشر.', CATS, TODAY);
    expect(p.kind).toBe('renewal');
    expect(p.renewal).toMatchObject({ kind: 'license', title: 'رخصة القيادة' });
    expect(p.renewal!.due_date).toMatch(/^2026-02-1[78]$/);
  });

  it('skips «من» lines without a name (account number) — Al Rajhi online', () => {
    const p = parseLocal('شراء انترنت\nبـ238 SAR\nمن 0106*\nمن THE CHEFZ\nمدى-ابل *0253\nفي 29/10/26 21:25', CATS, '2026-10-29');
    expect(p).toMatchObject({ kind: 'purchase', amount: 238, merchant: 'ذا شفز', card_last4: '0253', category: 'تطبيقات التوصيل', date: '2026-10-29', payment_method: 'online' });
  });

  it('cleans unknown merchants', () => {
    expect(prettyMerchant('ALMARAI SHOP*8812 RIYADH')).toBe('Almarai Shop');
    expect(prettyMerchant('مطعم الرومانسية')).toBe('مطعم الرومانسية');
  });
});

describe('hijri', () => {
  it('round-trips Umm al-Qura dates', () => {
    const iso = hijriToGregorian(1447, 1, 1)!;
    expect(toHijri(new Date(`${iso}T00:00:00Z`))).toEqual({ year: 1447, month: 1, day: 1 });
    for (const [y, m, d] of [[1446, 9, 1], [1448, 12, 29], [1450, 6, 15]] as const) {
      const g = hijriToGregorian(y, m, d)!;
      expect(toHijri(new Date(`${g}T00:00:00Z`))).toEqual({ year: y, month: m, day: d });
    }
  });

  it('finds dates in text', () => {
    expect(findDate('تنتهي في ١٤٤٧/٠١/٠١')?.hijri).toBe(true);
    expect(findDate('valid until 2027-03-15')).toEqual({ iso: '2027-03-15', hijri: false });
    expect(findDate('15/03/2027')).toEqual({ iso: '2027-03-15', hijri: false });
  });
});

describe('amount glued to currency (new bank format)', () => {
  it('reads «بـ103.84SAR» with merchant, card and date', () => {
    const p = parseLocal('شراء انترنت\nبـ103.84SAR\nمن0106*\nمنNoon\nمدى-ابل*0253\n16/11/26 11:00', CATS, '2026-11-16');
    expect(p).toMatchObject({
      kind: 'purchase', amount: 103.84, currency: 'SAR', merchant: 'نون', date: '2026-11-16',
      card_last4: '0253', payment_method: 'online', category: 'التسوق والمشتريات',
    });
  });

  it('maps «MYSR Jahe» to جاهز and keeps short city-based names', () => {
    expect(parseLocal('شراء انترنت\nبـ41SAR\nمن0106*\nمنMYSR Jahe\nمدى-ابل*0253\n12/11/26 09:50', CATS, '2026-11-16'))
      .toMatchObject({ amount: 41, merchant: 'جاهز', category: 'تطبيقات التوصيل' });
    expect(prettyMerchant('Riyadh Pa')).toBe('Riyadh Pa');
  });

  it('does not read currency codes inside links', () => {
    const p = parseLocal('نل أجور مكة والمدينة\nوتبرع بصك لشراء برادة سقيا المعتمرين bit.ly/jod8', CATS, '2026-11-16');
    expect(p.amount).toBeNull();
  });
});

describe('currency punctuation', () => {
  it('reads codes after a colon and before a full stop', () => {
    expect(parseLocal('شراء\nمبلغ:SAR 12', CATS, TODAY).amount).toBe(12);
    expect(parseLocal('Purchase of 50 SAR. at Danube', CATS, TODAY).amount).toBe(50);
  });
});

describe('international card purchase with exchange rate and fee', () => {
  const GREECE = 'شراء عبر نقاط البيع دولية (Apple Pay)\nرسوم العمليات الدولية 4.50 SAR\nسعر الصرف 4.08\nمبلغ 48.00 EUR\nبطاقة ائتمانية ***2264\nمن LIAM HOLD\nفي GRC\nالتاريخ 06/12/26 16:34\nالصرف المتبقي 43163.05 SAR';

  it('charges amount × rate + fee, not the fee or the remaining limit', () => {
    const p = parseLocal(GREECE, CATS, '2026-12-11');
    expect(p).toMatchObject({
      kind: 'purchase', amount: 48, currency: 'EUR', sar_amount: 200.34, fee: 4.5,
      country: 'GR', payment_method: 'apple_pay', card_last4: '2264', date: '2026-12-06',
    });
  });

  it('builds the expense in halalas with the fee kept apart', () => {
    const b = buildExpense(parseLocal(GREECE, CATS, '2026-12-11'), { rate: null, cardId: null });
    expect(b.ok && b.expense).toMatchObject({
      amount: 20034, fee_amount: 450, original_amount: 4800, original_currency: 'EUR', fx_rate: 4.08, country: 'GR',
    });
  });

  it('online USD purchase with rate and fee', () => {
    const p = parseLocal('شراء إنترنت \nبمبلغ 230.00 USD\nرسوم العمليات الدولية 19.86 SAR\nسعر الصرف 3.75\nبطاقة ائتمانية ***2264\nمن ANTHROPIC\nالتاريخ 06/11/26 04:08\nالصرف المتبقي 27672.71 SAR', CATS, '2026-12-11');
    expect(p).toMatchObject({ amount: 230, currency: 'USD', sar_amount: 882.36, fee: 19.86, payment_method: 'online' });
  });

  it('SAR purchase abroad keeps the SAR amount (rate 1 is ignored)', () => {
    const p = parseLocal('شراء إنترنت\nعبر: *1122, Visa\nب: 71 SAR\nمن: Netfli\nسعر تحويل العملات: 1\nرسوم العملية: 1.42 SAR\nالدولة: NL\nفى: 03/12/26 13:25', CATS, '2026-12-11');
    expect(p).toMatchObject({ amount: 71, currency: 'SAR', country: 'NL' });
  });
});
