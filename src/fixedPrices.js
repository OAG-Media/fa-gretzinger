/**
 * Fixpreise: Einstellungen (neu) vs. Snapshot am Auftrag (bestehend).
 *
 * WICHTIG:
 * - LEGACY_FIXED_PRICES nie ändern → alte KVs ohne Snapshot bleiben stabil.
 * - Neue Aufträge speichern fixed_prices Snapshot.
 * - Einstellungsänderungen betreffen NUR neue KVs / neue Snapshots.
 */

import { supabase } from './supabaseClient';

/** Historische Code-Defaults — nur für Aufträge OHNE fixed_prices. */
export const LEGACY_FIXED_PRICES = Object.freeze({
  fehlerdiagnose: 3.5,
  reinigung: 5,
  kleinmaterial: 2,
  endkontrolle: 3,
  unrepariert_zurueck: 14.5,
  arbeitszeit_hdo: 22,
  arbeitszeit_ido: 26,
  arbeitszeit_schwierig: 32,
  arbeitszeit_at_22: 22,
  arbeitszeit_at_26: 26,
  porto_at_special: 14.9
});

export const FIXED_PRICE_FIELDS = [
  { key: 'fehlerdiagnose', label: 'Fehlerdiagnose', group: 'arbeiten' },
  { key: 'reinigung', label: 'Reinigung', group: 'arbeiten' },
  { key: 'kleinmaterial', label: 'Kleinmaterial', group: 'arbeiten' },
  { key: 'endkontrolle', label: 'Endkontrolle', group: 'arbeiten' },
  { key: 'unrepariert_zurueck', label: 'Unrepariert zurück', group: 'freigabe' },
  { key: 'arbeitszeit_hdo', label: 'Arbeitszeit HDO (DE)', group: 'arbeitszeit_de' },
  { key: 'arbeitszeit_ido', label: 'Arbeitszeit IDO (DE)', group: 'arbeitszeit_de' },
  { key: 'arbeitszeit_schwierig', label: 'Arbeitszeit schwierige Fälle (DE)', group: 'arbeitszeit_de' },
  { key: 'arbeitszeit_at_22', label: 'Arbeitszeit 22 € (AT)', group: 'arbeitszeit_at' },
  { key: 'arbeitszeit_at_26', label: 'Arbeitszeit 26 € (AT)', group: 'arbeitszeit_at' },
  { key: 'porto_at_special', label: 'Porto AT Spezial', group: 'porto' }
];

export function emptyPriceMap(base = LEGACY_FIXED_PRICES) {
  const out = {};
  FIXED_PRICE_FIELDS.forEach(({ key }) => {
    out[key] = Number(base[key] ?? LEGACY_FIXED_PRICES[key] ?? 0);
  });
  return out;
}

export function normalizePriceMap(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = emptyPriceMap();
  FIXED_PRICE_FIELDS.forEach(({ key }) => {
    if (src[key] != null && src[key] !== '') {
      const n = parseFloat(String(src[key]).replace(',', '.'));
      if (Number.isFinite(n)) out[key] = n;
    }
  });
  return out;
}

/** Preise für Land aus Settings (ohne Auftrag-Snapshot). */
export function resolveSettingsPrices(settings, countryCode = 'DE') {
  const perCountry = !!settings?.per_country;
  const globalPrices = normalizePriceMap(settings?.global_prices || LEGACY_FIXED_PRICES);
  if (!perCountry) return globalPrices;
  const code = String(countryCode || 'DE').toUpperCase() === 'AT' ? 'AT' : 'DE';
  const countryMap = code === 'AT' ? settings?.at_prices : settings?.de_prices;
  // Land überschreibt Global nur wo gesetzt; fehlende Keys aus Global
  const merged = { ...globalPrices, ...normalizePriceMap(countryMap || {}) };
  // Bei AT: DE-Arbeitszeit-Keys dürfen fehlen; bei DE: AT-Keys egal
  return normalizePriceMap(merged);
}

/**
 * Effektive Preise für einen Auftrag:
 * - mit Snapshot → Snapshot (manuelle Anpassungen bleiben)
 * - ohne Snapshot → LEGACY (alte KVs unberührt von neuen Settings!)
 */
export function pricesForOrder(orderOrSnapshot, { forNewOrder = false, settings = null, countryCode = 'DE' } = {}) {
  const snap = orderOrSnapshot?.fixed_prices || orderOrSnapshot;
  if (snap && typeof snap === 'object' && Object.keys(snap).length > 0) {
    return normalizePriceMap(snap);
  }
  if (forNewOrder && settings) {
    return resolveSettingsPrices(settings, countryCode);
  }
  return normalizePriceMap(LEGACY_FIXED_PRICES);
}

export function resolveArbeitszeitFromPrices(prices, { country = 'DE', idoHdo = 'IDO', austriaArbeitszeit = '26' } = {}) {
  const p = normalizePriceMap(prices);
  if (String(country).toUpperCase() === 'AT') {
    return austriaArbeitszeit === '22' ? p.arbeitszeit_at_22 : p.arbeitszeit_at_26;
  }
  const typ = String(idoHdo || 'IDO').toUpperCase();
  if (typ === 'HDO') return p.arbeitszeit_hdo;
  if (typ === 'SCHWIERIG') return p.arbeitszeit_schwierig;
  return p.arbeitszeit_ido;
}

/** Aktiver Arbeitszeit-Key je nach Land/Typ (für Bleistift-Edit). */
export function activeArbeitszeitKey({ country = 'DE', idoHdo = 'IDO', austriaArbeitszeit = '26' } = {}) {
  if (String(country).toUpperCase() === 'AT') {
    return austriaArbeitszeit === '22' ? 'arbeitszeit_at_22' : 'arbeitszeit_at_26';
  }
  const typ = String(idoHdo || 'IDO').toUpperCase();
  if (typ === 'HDO') return 'arbeitszeit_hdo';
  if (typ === 'SCHWIERIG') return 'arbeitszeit_schwierig';
  return 'arbeitszeit_ido';
}

/** ARBEITEN-Katalog mit Fixpreisen aus Snapshot/Settings überschreiben. */
export function buildArbeitenWithPrices(arbeitenCatalog, prices) {
  const p = normalizePriceMap(prices);
  const fixedKeys = {
    fehlerdiagnose: p.fehlerdiagnose,
    reinigung: p.reinigung,
    kleinmaterial: p.kleinmaterial,
    endkontrolle: p.endkontrolle
  };
  return (arbeitenCatalog || []).map((a) => {
    if (Object.prototype.hasOwnProperty.call(fixedKeys, a.key)) {
      return { ...a, price: fixedKeys[a.key] };
    }
    return a;
  });
}

/**
 * Nettopreis + Porto aus aktuellen Formularwerten und Preis-Snapshot.
 * Rein / ohne Side-Effects — für UI, Speichern und Pencil-Sofort-Update.
 */
export function computeRepairNetPorto({
  prices,
  country = 'DE',
  countryPortoDefault = 0,
  idoHdo = 'IDO',
  austriaArbeitszeit = '26',
  freigabe = 'Keine angabe',
  unrepariertKostenlos = false,
  kulanz = false,
  kulanzPorto = 'ja',
  manualPorto = '',
  arbeiten = {},
  arbeitenManual = {},
  customArbeiten = [],
  arbeitenCatalog = []
}) {
  const p = normalizePriceMap(prices);
  const arbeitszeit = resolveArbeitszeitFromPrices(p, { country, idoHdo, austriaArbeitszeit });
  const catalog = buildArbeitenWithPrices(arbeitenCatalog, p);

  let porto = Number(countryPortoDefault) || 0;
  if (kulanzPorto === 'nein') {
    porto = 0;
  } else if (kulanzPorto === 'austria' && String(country).toUpperCase() === 'AT') {
    porto = p.porto_at_special;
  } else if (kulanzPorto === 'manual' && manualPorto !== '' && manualPorto != null) {
    porto = parseFloat(String(manualPorto).replace(',', '.')) || 0;
  }

  let net = 0;
  if (freigabe === 'Unrepariert zurückschicken') {
    net = unrepariertKostenlos ? 0 : p.unrepariert_zurueck;
  } else if (freigabe === 'Verschrotten') {
    net = 0;
    porto = 0;
  } else if (freigabe === 'Garantie' || freigabe === 'Reklamation') {
    net = 0;
  } else if (kulanz) {
    net = 0;
  } else {
    catalog.forEach((a) => {
      if (!arbeiten[a.key]) return;
      if (a.price) {
        if (a.price === 'country') net += arbeitszeit;
        else net += Number(a.price) || 0;
      } else {
        const val = arbeitenManual[a.key];
        if (val) net += parseFloat(String(val).replace(',', '.')) || 0;
      }
    });
    (customArbeiten || []).forEach((row) => {
      if (row.checked && row.price) {
        net += parseFloat(String(row.price).replace(',', '.')) || 0;
      }
    });
  }

  return {
    net: parseFloat(net.toFixed(2)),
    porto: parseFloat(porto.toFixed(2)),
    arbeitszeit: parseFloat(Number(arbeitszeit).toFixed(2))
  };
}

export function formatEuro(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(2).replace('.', ',')} €`;
}

export async function loadFixedPriceSettings() {
  const { data, error } = await supabase
    .from('fixed_price_settings')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    return {
      id: null,
      per_country: false,
      global_prices: emptyPriceMap(),
      de_prices: emptyPriceMap(),
      at_prices: emptyPriceMap()
    };
  }
  return {
    ...data,
    global_prices: normalizePriceMap(data.global_prices),
    de_prices: normalizePriceMap(data.de_prices),
    at_prices: normalizePriceMap(data.at_prices)
  };
}

export async function saveFixedPriceSettings(settings) {
  const payload = {
    per_country: !!settings.per_country,
    global_prices: normalizePriceMap(settings.global_prices),
    de_prices: normalizePriceMap(settings.de_prices),
    at_prices: normalizePriceMap(settings.at_prices),
    updated_at: new Date().toISOString()
  };
  if (settings.id) {
    const { data, error } = await supabase
      .from('fixed_price_settings')
      .update(payload)
      .eq('id', settings.id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase
    .from('fixed_price_settings')
    .insert([payload])
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

/** Rechnung zu Auftrag finden (falls verrechnet). */
export async function findInvoiceLinkForRepairOrder(repairOrderId) {
  if (!repairOrderId) return null;
  const { data, error } = await supabase
    .from('invoice_items')
    .select('id, invoice_id, repair_amount, porto, line_total, invoices(id, invoice_number, status, subtotal, tax_amount, total_amount, tax_rate)')
    .eq('repair_order_id', repairOrderId)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/** Nettopreis + Porto einer Rechnungsposition + Summen der Rechnung neu setzen. */
export async function updateInvoiceItemForRepairOrder({ repairOrderId, repairAmount, porto }) {
  const link = await findInvoiceLinkForRepairOrder(repairOrderId);
  if (!link?.id || !link.invoice_id) return null;

  const repair = Number(repairAmount) || 0;
  const portoVal = Number(porto) || 0;
  const lineTotal = repair + portoVal;

  const { error: itemErr } = await supabase
    .from('invoice_items')
    .update({
      repair_amount: repair,
      porto: portoVal,
      line_total: lineTotal
    })
    .eq('id', link.id);
  if (itemErr) throw itemErr;

  const { data: items, error: listErr } = await supabase
    .from('invoice_items')
    .select('line_total')
    .eq('invoice_id', link.invoice_id);
  if (listErr) throw listErr;

  const subtotal = (items || []).reduce((s, it) => s + (Number(it.line_total) || 0), 0);
  const taxRate = Number(link.invoices?.tax_rate);
  const rate = Number.isFinite(taxRate) ? taxRate : 0.19;
  // tax_rate in DB sometimes 19 vs 0.19
  const normalizedRate = rate > 1 ? rate / 100 : rate;
  const taxAmount = subtotal * normalizedRate;
  const totalAmount = subtotal + taxAmount;

  const { error: invErr } = await supabase
    .from('invoices')
    .update({
      subtotal: parseFloat(subtotal.toFixed(2)),
      tax_amount: parseFloat(taxAmount.toFixed(2)),
      total_amount: parseFloat(totalAmount.toFixed(2)),
      updated_at: new Date().toISOString()
    })
    .eq('id', link.invoice_id);
  if (invErr) throw invErr;

  return {
    invoiceId: link.invoice_id,
    invoiceNumber: link.invoices?.invoice_number || null
  };
}
