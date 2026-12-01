import React, { useState, useEffect, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, useNavigate, useLocation, useParams } from 'react-router-dom';
import './App.css';
import './ModernDashboard.css';
import { supabase, fetchAllPages } from './supabaseClient';
import { getManualItemLineTotal, getManualItemKommission } from './invoicePdfExport.js';
import {
  formatGermanDecimal,
  calculateInvoicePositionTotals,
  buildInvoiceExcelRows,
  downloadInvoicePositionsExcel
} from './invoiceExportUtils.js';
import ModernHome, { ModernShell, ModernStaffHome } from './ModernDashboard';
import FinanzenPage from './FinanzenPage';
import KontaktlistePage from './KontaktlistePage';
import EmailsPage from './EmailsPage';
import PostfachPage from './PostfachPage';
import SendEmailModal from './SendEmailModal';
import PdfGrabPreview from './PdfGrabPreview';
import { NoticeProvider } from './AppNotice';
import { buildInvoiceEmailVars, buildKvEmailVars } from './emailTemplateVars';
import { buildKvPdfAttachment } from './kvEmailUtils';
import { buildInvoicePdfAttachment } from './invoiceEmailUtils';
import { pdfBase64ToObjectUrl } from './emailAttachmentUtils';
import {
  evaluateInvoiceNumber,
  getExpectedNextInvoiceNumber,
  invoiceNumberBorderColor
} from './invoiceNumberValidation';
import {
  generateRepairOrderPDF,
  FREIGABE_OPTIONS,
  FEHLERANGABEN,
  ARBEITEN
} from './repairOrderPdfExport';
import {
  LEGACY_FIXED_PRICES,
  FIXED_PRICE_FIELDS,
  emptyPriceMap,
  normalizePriceMap,
  resolveSettingsPrices,
  pricesForOrder,
  buildArbeitenWithPrices,
  computeRepairNetPorto,
  formatEuro,
  loadFixedPriceSettings,
  saveFixedPriceSettings,
  findInvoiceLinkForRepairOrder,
  updateInvoiceItemForRepairOrder
} from './fixedPrices';
import {
  toAuthEmail,
  roleFromSessionUser,
  getStoredRole,
  setStoredRole,
  clearStoredRole,
  canAccessInvoices
} from './authRoles';

const MailIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 7 9-7" />
  </svg>
);

const SentStatusBadge = ({ sentAt }) => (
  sentAt ? (
    <span style={{ color: '#15803d', fontWeight: 600, fontSize: 12 }}>versendet</span>
  ) : (
    <span style={{ color: '#ea580c', fontWeight: 600, fontSize: 12 }}>noch nicht versendet</span>
  )
);

// Custom hook for handling unsaved changes warnings
const useUnsavedChangesWarning = (hasUnsavedChanges, message = 'Sind Sie sich sicher, dass die Seite verlassen wollen? Ungespeicherte Änderungen gehen eventuell verloren') => {
  const navigate = useNavigate();
  const location = useLocation();
  const shouldWarn = hasUnsavedChanges && location.pathname === '/reperaturauftrag';

  // Handle browser beforeunload
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (shouldWarn) {
        e.preventDefault();
        e.returnValue = message;
        return message;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [shouldWarn, message]);

  // Handle React Router navigation (breadcrumbs, etc.)
  useEffect(() => {
    const handleNavigation = (e) => {
      if (shouldWarn) {
        e.preventDefault();
        const confirmed = window.confirm(message);
        if (confirmed) {
          // Allow navigation
          navigate(e.target.href || e.target.getAttribute('to'));
        }
      }
    };

    // Add click listeners to navigation elements
    const navigationElements = document.querySelectorAll('a[href], button[onclick*="navigate"], button[onclick*="window.location"]');
    navigationElements.forEach(element => {
      element.addEventListener('click', handleNavigation);
    });

    return () => {
      navigationElements.forEach(element => {
        element.removeEventListener('click', handleNavigation);
      });
    };
  }, [shouldWarn, message, navigate]);
};

const COUNTRY_OPTIONS = [
  { key: 'DE', label: 'Deutschland', arbeitszeit: 22.0, porto: 5.95, tax_rate: 0.19 },
  { key: 'AT', label: 'Österreich', arbeitszeit: 26.0, porto: 9.0, tax_rate: 0.0 },
];

const isAustriaCountry = (value) => {
  const n = String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return n === 'at' || n.includes('osterreich') || n.includes('austria');
};

const countryToCode = (value, fallback = 'DE') =>
  isAustriaCountry(value) ? 'AT' : (value ? 'DE' : fallback);

const MAX_CUSTOM_ARBEITEN = 3;
const PDF_VERSION_CURRENT = 2;

const PencilIconSmall = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

// Settings: manage country tax / porto / arbeitszeit defaults + Fixpreise
const EinstellungenPage = ({ navigate }) => {
  const [countries, setCountries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [priceSettings, setPriceSettings] = useState({
    id: null,
    per_country: false,
    global_prices: emptyPriceMap(),
    de_prices: emptyPriceMap(),
    at_prices: emptyPriceMap()
  });
  const [priceTab, setPriceTab] = useState('global'); // global | DE | AT
  const [form, setForm] = useState({
    country_code: '',
    country_label: '',
    tax_rate: '0.19',
    porto: '5.95',
    arbeitszeit: '22'
  });

  const loadCountries = async () => {
    try {
      setLoading(true);
      const [{ data, error }, prices] = await Promise.all([
        supabase.from('country_settings').select('*').order('sort_order', { ascending: true }),
        loadFixedPriceSettings()
      ]);
      if (error) throw error;
      setCountries(data || []);
      setPriceSettings(prices);
      setPriceTab(prices.per_country ? 'DE' : 'global');
    } catch (error) {
      console.error('Error loading country settings:', error);
      alert('Fehler beim Laden der Ländereinstellungen: ' + error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCountries();
  }, []);

  const activePriceMapKey = !priceSettings.per_country
    ? 'global_prices'
    : (priceTab === 'AT' ? 'at_prices' : 'de_prices');

  const setActivePriceField = (key, value) => {
    setPriceSettings((prev) => ({
      ...prev,
      [activePriceMapKey]: {
        ...prev[activePriceMapKey],
        [key]: value
      }
    }));
  };

  const handleSaveFixedPrices = async () => {
    try {
      setSaving(true);
      const saved = await saveFixedPriceSettings(priceSettings);
      setPriceSettings({
        ...saved,
        global_prices: normalizePriceMap(saved.global_prices),
        de_prices: normalizePriceMap(saved.de_prices),
        at_prices: normalizePriceMap(saved.at_prices)
      });
      alert('Fixpreise gespeichert.\n\nWichtig: Bestehende KVs und Rechnungen bleiben unverändert. Neue Preise gelten nur für neue Aufträge.');
    } catch (error) {
      alert('Fehler beim Speichern der Fixpreise: ' + error.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (country) => {
    try {
      setSaving(true);
      const { error } = await supabase
        .from('country_settings')
        .update({
          country_label: country.country_label,
          tax_rate: parseFloat(String(country.tax_rate).replace(',', '.')),
          porto: parseFloat(String(country.porto).replace(',', '.')),
          arbeitszeit: parseFloat(String(country.arbeitszeit).replace(',', '.')),
          updated_at: new Date().toISOString()
        })
        .eq('id', country.id);
      if (error) throw error;
      await loadCountries();
      alert('Einstellungen gespeichert.');
    } catch (error) {
      alert('Fehler beim Speichern: ' + error.message);
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async () => {
    if (!form.country_code.trim() || !form.country_label.trim()) {
      alert('Bitte Ländercode und Name ausfüllen.');
      return;
    }
    try {
      setSaving(true);
      const { error } = await supabase.from('country_settings').insert([{
        country_code: form.country_code.trim().toUpperCase(),
        country_label: form.country_label.trim(),
        tax_rate: parseFloat(String(form.tax_rate).replace(',', '.')) || 0,
        porto: parseFloat(String(form.porto).replace(',', '.')) || 0,
        arbeitszeit: parseFloat(String(form.arbeitszeit).replace(',', '.')) || 0,
        sort_order: (countries.length || 0) + 1,
        active: true
      }]);
      if (error) throw error;
      setForm({ country_code: '', country_label: '', tax_rate: '0.19', porto: '5.95', arbeitszeit: '22' });
      await loadCountries();
    } catch (error) {
      alert('Fehler beim Anlegen: ' + error.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ padding: '2rem', maxWidth: 900, margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', marginBottom: '2rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
        <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 60, marginRight: 24 }} />
        <h1 style={{ fontWeight: 400, color: '#1d426a', fontSize: '1.8rem', margin: 0 }}>Einstellungen</h1>
      </header>

      <button
        onClick={() => navigate('/')}
        style={{ marginBottom: '1.5rem', padding: '8px 16px', background: '#6c757d', color: 'white', border: 'none', borderRadius: 6, cursor: 'pointer' }}
      >
        ← Zurück zum Hauptmenü
      </button>

      <div style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: 8, padding: '1.5rem', marginBottom: '1.5rem' }}>
        <h2 style={{ color: '#1d426a', marginTop: 0 }}>Länder / Steuer / Porto</h2>
        <p style={{ color: '#666', fontSize: 14 }}>
          Diese Werte sind die Voreinstellung für neue Reparaturaufträge. Porto kann weiterhin pro Auftrag manuell angepasst werden.
        </p>

        {loading ? (
          <p>Lade…</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #e0e0e0', textAlign: 'left' }}>
                <th style={{ padding: 8 }}>Code</th>
                <th style={{ padding: 8 }}>Land</th>
                <th style={{ padding: 8 }}>MwSt (z.B. 0,19)</th>
                <th style={{ padding: 8 }}>Porto €</th>
                <th style={{ padding: 8 }}>Arbeitszeit €</th>
                <th style={{ padding: 8 }}></th>
              </tr>
            </thead>
            <tbody>
              {countries.map((c) => (
                <tr key={c.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                  <td style={{ padding: 8 }}>{c.country_code}</td>
                  <td style={{ padding: 8 }}>
                    <input
                      value={c.country_label}
                      onChange={(e) => setCountries((prev) => prev.map((x) => x.id === c.id ? { ...x, country_label: e.target.value } : x))}
                      style={{ padding: 6, width: '100%', boxSizing: 'border-box' }}
                    />
                  </td>
                  <td style={{ padding: 8 }}>
                    <input
                      value={c.tax_rate}
                      onChange={(e) => setCountries((prev) => prev.map((x) => x.id === c.id ? { ...x, tax_rate: e.target.value } : x))}
                      style={{ padding: 6, width: 90 }}
                    />
                  </td>
                  <td style={{ padding: 8 }}>
                    <input
                      value={c.porto}
                      onChange={(e) => setCountries((prev) => prev.map((x) => x.id === c.id ? { ...x, porto: e.target.value } : x))}
                      style={{ padding: 6, width: 90 }}
                    />
                  </td>
                  <td style={{ padding: 8 }}>
                    <input
                      value={c.arbeitszeit}
                      onChange={(e) => setCountries((prev) => prev.map((x) => x.id === c.id ? { ...x, arbeitszeit: e.target.value } : x))}
                      style={{ padding: 6, width: 90 }}
                    />
                  </td>
                  <td style={{ padding: 8 }}>
                    <button
                      onClick={() => handleSave(c)}
                      disabled={saving}
                      style={{ padding: '6px 12px', background: '#1d426a', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer' }}
                    >
                      Speichern
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: 8, padding: '1.5rem' }}>
        <h3 style={{ color: '#1d426a', marginTop: 0 }}>Land hinzufügen</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <input placeholder="Code (z.B. CH)" value={form.country_code} onChange={(e) => setForm({ ...form, country_code: e.target.value })} style={{ padding: 8, width: 100 }} />
          <input placeholder="Name" value={form.country_label} onChange={(e) => setForm({ ...form, country_label: e.target.value })} style={{ padding: 8, flex: 1, minWidth: 140 }} />
          <input placeholder="MwSt" value={form.tax_rate} onChange={(e) => setForm({ ...form, tax_rate: e.target.value })} style={{ padding: 8, width: 80 }} />
          <input placeholder="Porto" value={form.porto} onChange={(e) => setForm({ ...form, porto: e.target.value })} style={{ padding: 8, width: 80 }} />
          <input placeholder="Arbeitszeit" value={form.arbeitszeit} onChange={(e) => setForm({ ...form, arbeitszeit: e.target.value })} style={{ padding: 8, width: 90 }} />
          <button onClick={handleAdd} disabled={saving} style={{ padding: '8px 16px', background: '#28a745', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
            Hinzufügen
          </button>
        </div>
      </div>

      <div style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: 8, padding: '1.5rem', marginTop: '1.5rem' }}>
        <h2 style={{ color: '#1d426a', marginTop: 0 }}>Fixpreise (KV / Rechnung)</h2>
        <p style={{ color: '#666', fontSize: 14, marginTop: 0 }}>
          Diese Preise gelten nur für <strong>neue</strong> Reparaturaufträge / KVs.
          Bereits gespeicherte KVs und Rechnungen bleiben unverändert, bis am Auftrag manuell per Bleistift angepasst wird.
        </p>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 14 }}>
          <input
            type="checkbox"
            checked={!!priceSettings.per_country}
            onChange={(e) => {
              const on = e.target.checked;
              setPriceSettings((prev) => ({ ...prev, per_country: on }));
              setPriceTab(on ? 'DE' : 'global');
            }}
          />
          Preise getrennt nach Land (DE / AT) pflegen
        </label>

        {priceSettings.per_country && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            {['DE', 'AT'].map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setPriceTab(tab)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: priceTab === tab ? '2px solid #1d426a' : '1px solid #ccc',
                  background: priceTab === tab ? '#e8eef5' : '#fff',
                  cursor: 'pointer',
                  fontWeight: priceTab === tab ? 600 : 400
                }}
              >
                {tab === 'DE' ? 'Deutschland' : 'Österreich'}
              </button>
            ))}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: '8px 12px', maxWidth: 520, alignItems: 'center' }}>
          {FIXED_PRICE_FIELDS
            .filter((f) => {
              if (!priceSettings.per_country) return true;
              if (f.group === 'arbeiten' || f.group === 'freigabe' || f.group === 'porto') return true;
              if (priceTab === 'AT') return f.group === 'arbeitszeit_at';
              return f.group === 'arbeitszeit_de';
            })
            .map((f) => (
              <React.Fragment key={f.key}>
                <label style={{ fontSize: 14, color: '#333' }}>{f.label}</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={priceSettings[activePriceMapKey]?.[f.key] ?? ''}
                  onChange={(e) => setActivePriceField(f.key, e.target.value)}
                  style={{ padding: '6px 8px', border: '1px solid #ccc', borderRadius: 4, textAlign: 'right' }}
                />
              </React.Fragment>
            ))}
        </div>

        <button
          type="button"
          onClick={handleSaveFixedPrices}
          disabled={saving || loading}
          style={{ marginTop: 16, padding: '8px 16px', background: '#1d426a', color: 'white', border: 'none', borderRadius: 6, cursor: 'pointer' }}
        >
          Fixpreise speichern
        </button>
      </div>
    </div>
  );
};

// Dashboard Component - Classic tiles (default). Modern shell is handled in AppContent.
const Dashboard = ({ onLogout, navigate, role = 'mitarbeiter' }) => {
  const [hoveredButton, setHoveredButton] = useState(null);
  const showInvoices = canAccessInvoices(role);

  const tiles = [
    {
      id: 'akustiker',
      title: 'Akustiker',
      text: 'Kunden verwalten und bearbeiten',
      path: '/akustiker',
      button: 'Akustiker öffnen'
    },
    {
      id: 'erstellen',
      title: 'Reparaturauftrag erstellen',
      text: 'Neuen Reparaturauftrag anlegen',
      path: '/reperaturauftrag',
      button: 'Reparaturauftrag erstellen'
    },
    {
      id: 'anzeigen',
      title: 'Erstellte Reparaturaufträge',
      text: 'Alle Reparaturaufträge anzeigen',
      path: '/erstellte-reperaturauftrage',
      button: 'Reparaturaufträge anzeigen'
    },
    ...(showInvoices
      ? [
          {
            id: 'rechnungen',
            title: 'Erstellte Rechnungen',
            text: 'Alle Rechnungen verwalten und einsehen',
            path: '/erstellte-rechnungen',
            button: 'Rechnungen anzeigen'
          },
          {
            id: 'finanzen',
            title: 'Finanzen',
            text: 'Umsatz analysieren, filtern und als PDF exportieren',
            path: '/finanzen',
            button: 'Finanzen öffnen'
          }
        ]
      : []),
    {
      id: 'einstellungen',
      title: 'Einstellungen',
      text: 'Länder, Steuern und Portokosten verwalten',
      path: '/einstellungen',
      button: 'Einstellungen öffnen'
    }
  ];
  
  return (
    <div style={{ padding: '2rem', textAlign: 'center', height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', position: 'relative' }}>
      <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 80, marginBottom: '2rem' }} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '2rem', maxWidth: '800px', margin: '0 auto', width: '100%' }}>
        {tiles.map((tile) => (
          <div key={tile.id} style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: 8, padding: '1.2rem 1.5rem', boxShadow: '0 1px 4px #0001' }}>
            <h3 style={{ color: '#1d426a', marginBottom: '1rem' }}>{tile.title}</h3>
            <p style={{ color: '#666', marginBottom: '1rem' }}>{tile.text}</p>
            <button 
              onClick={() => navigate(tile.path)}
              onMouseEnter={(e) => {
                e.target.style.transform = 'scale(1.05)';
                setHoveredButton(tile.id);
              }}
              onMouseLeave={(e) => {
                e.target.style.transform = 'scale(1)';
                setHoveredButton(null);
              }}
              style={{ 
                padding: '10px 20px', 
                background: hoveredButton === tile.id ? '#2a5a8a' : '#1d426a', 
                color: 'white', 
                border: 'none', 
                borderRadius: '6px', 
                cursor: 'pointer',
                transition: 'all 0.2s ease'
              }}
            >
              {tile.button}
            </button>
          </div>
        ))}
      </div>
      <button 
        onClick={onLogout}
        onMouseEnter={(e) => {
          e.target.style.transform = 'scale(1.05)';
          setHoveredButton('abmelden');
        }}
        onMouseLeave={(e) => {
          e.target.style.transform = 'scale(1)';
          setHoveredButton(null);
        }}
        style={{ 
          marginTop: '2rem', 
          padding: '8px 18px', 
          background: hoveredButton === 'abmelden' ? '#c82333' : '#dc3545', 
          color: 'white', 
          border: 'none', 
          borderRadius: '6px', 
          cursor: 'pointer',
          transition: 'all 0.2s ease'
        }}
      >
        Abmelden
      </button>
    </div>
  );
};

// Akustiker Management Page Component
const AkustikerPage = ({ customers, setShowAddAkustikerModal, showAddAkustikerModal, newAkustiker, setNewAkustiker, handleAddAkustiker, navigate, loadCustomers }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState('company'); // 'company', 'branch', 'contact_person', 'street', 'location'
  const [sortOrder, setSortOrder] = useState('asc'); // 'asc', 'desc'
  const [showArchived, setShowArchived] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [editForm, setEditForm] = useState({
    branch: '',
    company: '',
    street: '',
    location: '',
    country: 'DE',
    contact_person: '',
    email: '',
    invoice_email: '',
    billing_street: '',
    billing_location: '',
    billing_country: '',
    ust_id: ''
  });
  
  // Filter and sort customers
  const filteredAndSortedCustomers = customers
    .filter(customer => !!customer.archived === showArchived)
    .filter(customer => {
      if (!searchTerm.trim()) return true;
      const search = searchTerm.toLowerCase();
      return (
        customer.company?.toLowerCase().includes(search) ||
        customer.branch?.toLowerCase().includes(search) ||
        customer.street?.toLowerCase().includes(search) ||
        customer.location?.toLowerCase().includes(search) ||
        customer.country?.toLowerCase().includes(search) ||
        customer.contact_person?.toLowerCase().includes(search) ||
        customer.email?.toLowerCase().includes(search)
      );
    })
    .sort((a, b) => {
      let aValue, bValue;
      
              switch (sortBy) {
          case 'company':
            aValue = a.company || '';
            bValue = b.company || '';
            break;
          case 'branch':
            aValue = a.branch || '';
            bValue = b.branch || '';
            break;
          case 'contact_person':
            aValue = a.contact_person || '';
            bValue = b.contact_person || '';
            break;
          case 'street':
            aValue = a.street || '';
            bValue = b.street || '';
            break;
          case 'location':
            aValue = a.location || '';
            bValue = b.location || '';
            break;
          default:
            aValue = a.company || '';
            bValue = b.company || '';
        }
      
      if (sortOrder === 'asc') {
        return aValue.localeCompare(bValue);
      } else {
        return bValue.localeCompare(aValue);
             }
     });

  const activeCustomersCount = customers.filter(c => !c.archived).length;
  const archivedCustomersCount = customers.filter(c => !!c.archived).length;

  const normalizeAkustikerText = (value) =>
    (value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9äöüß]/gi, '')
      .trim();

  const stringSimilarity = (a, b) => {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const longer = a.length > b.length ? a : b;
    const shorter = a.length > b.length ? b : a;
    if (longer.includes(shorter) && shorter.length >= 4) {
      return shorter.length / longer.length;
    }
    // Dice coefficient on bigrams
    if (a.length < 2 || b.length < 2) return 0;
    const bigrams = (s) => {
      const map = new Map();
      for (let i = 0; i < s.length - 1; i++) {
        const bg = s.slice(i, i + 2);
        map.set(bg, (map.get(bg) || 0) + 1);
      }
      return map;
    };
    const aMap = bigrams(a);
    const bMap = bigrams(b);
    let intersection = 0;
    aMap.forEach((count, bg) => {
      if (bMap.has(bg)) intersection += Math.min(count, bMap.get(bg));
    });
    return (2 * intersection) / (a.length - 1 + b.length - 1);
  };

  // Duplicate / similar acousticians (exclude large multi-branch chains like Langer)
  const MULTI_BRANCH_THRESHOLD = 6;
  const duplicateAnalysis = (() => {
    const active = customers.filter(c => !c.archived);
    const companyStreetCounts = {};
    active.forEach((c) => {
      const key = normalizeAkustikerText(c.company);
      if (!companyStreetCounts[key]) companyStreetCounts[key] = new Set();
      companyStreetCounts[key].add(normalizeAkustikerText(c.street) || `id:${c.id}`);
    });

    const isLargeChain = (company) =>
      (companyStreetCounts[normalizeAkustikerText(company)]?.size || 0) >= MULTI_BRANCH_THRESHOLD;

    // Exact / very same: same company + street
    const exactMap = new Map();
    active.forEach((c) => {
      const key = `${normalizeAkustikerText(c.company)}|${normalizeAkustikerText(c.street)}`;
      if (!normalizeAkustikerText(c.company) || !normalizeAkustikerText(c.street)) return;
      if (!exactMap.has(key)) exactMap.set(key, []);
      exactMap.get(key).push(c);
    });
    const exactGroups = [...exactMap.values()]
      .filter(group => group.length >= 2)
      .sort((a, b) => b.length - a.length);

    const exactIds = new Set(exactGroups.flat().map(c => c.id));

    // Similar: same/similar company name, not large chains, not already in exact groups,
    // and not user-confirmed as OK (duplicate_ok)
    const similarMap = new Map();
    active.forEach((c) => {
      if (c.duplicate_ok) return;
      if (exactIds.has(c.id)) return;
      if (isLargeChain(c.company)) return;
      const companyKey = normalizeAkustikerText(c.company);
      if (!companyKey) return;
      // Find existing similar bucket
      let matchedKey = null;
      for (const key of similarMap.keys()) {
        if (stringSimilarity(companyKey, key) >= 0.82) {
          matchedKey = key;
          break;
        }
      }
      const bucketKey = matchedKey || companyKey;
      if (!similarMap.has(bucketKey)) similarMap.set(bucketKey, []);
      similarMap.get(bucketKey).push(c);
    });

    const similarGroups = [...similarMap.values()]
      .filter(group => {
        if (group.length < 2) return false;
        // Prefer cases with overlapping/similar streets or near-identical names
        const streets = new Set(group.map(c => normalizeAkustikerText(c.street)));
        const names = group.map(c => normalizeAkustikerText(c.company));
        const nameVariants = new Set(names).size > 1;
        const fewStreets = streets.size <= Math.max(2, Math.ceil(group.length / 2));
        return nameVariants || fewStreets || group.length >= 2;
      })
      // Still hide pure multi-street chains that slipped through
      .filter(group => {
        const streets = new Set(group.map(c => normalizeAkustikerText(c.street)));
        return streets.size < MULTI_BRANCH_THRESHOLD;
      })
      .sort((a, b) => b.length - a.length);

    return { exactGroups, similarGroups };
  })();

  // Edit customer handlers
  const handleEditCustomer = (customer) => {
    setEditingCustomer(customer);
    setEditForm({
      branch: customer.branch || '',
      company: customer.company || '',
      street: customer.street || '',
      location: customer.location || '',
      country: countryToCode(customer.country),
      contact_person: customer.contact_person || '',
      email: customer.email || '',
      invoice_email: customer.invoice_email || '',
      billing_street: customer.billing_street || '',
      billing_location: customer.billing_location || '',
      // Kein stilles Fallback auf Filialland — Rechnungsland muss gesetzt sein
      billing_country: customer.billing_country ? countryToCode(customer.billing_country, '') : '',
      ust_id: customer.ust_id || ''
    });
    setShowEditModal(true);
  };

  const handleUpdateCustomer = async () => {
    try {
      if (!editForm.billing_country) {
        alert('Rechnungsland fehlt.\n\nBitte unter Rechnungsadresse das Land (Deutschland oder Österreich) auswählen.');
        return;
      }
      if (editForm.billing_country === 'AT' && !String(editForm.ust_id || '').trim()) {
        alert('Für Österreich bitte eine USt-ID-Nr. angeben.');
        return;
      }

      const hasBillingAddress = !!(editForm.billing_street || editForm.billing_location);
      const otherAcousticians = customers.filter(customer => 
        customer.company === editForm.company && 
        customer.id !== editingCustomer.id &&
        !customer.archived &&
        (!customer.billing_street && !customer.billing_location && !customer.billing_country)
      );

      let shouldUpdateAll = false;
      
      if ((hasBillingAddress || editForm.billing_country) && otherAcousticians.length > 0) {
        const confirmMessage = `${otherAcousticians.length} weitere Akustiker für ${editForm.company} entdeckt, möchten Sie diese Rechnungsadresse für alle weiteren ${otherAcousticians.length} Akustiker übernehmen?`;
        shouldUpdateAll = window.confirm(confirmMessage);
      }

      // Update current customer
      const updateData = {
        branch: editForm.branch,
        company: editForm.company,
        street: editForm.street,
        location: editForm.location,
        country: editForm.country === 'DE' ? 'Deutschland' : 'Österreich',
        contact_person: editForm.contact_person,
        email: editForm.email || null,
        invoice_email: editForm.invoice_email || null,
        billing_street: editForm.billing_street || null,
        billing_location: editForm.billing_location || null,
        billing_country: editForm.billing_country === 'DE' ? 'Deutschland' : 'Österreich',
        ust_id: editForm.ust_id || null
      };
      
      const { data, error } = await supabase
        .from('customers')
        .update(updateData)
        .eq('id', editingCustomer.id);
      
      if (error) throw error;

      // Update other acousticians from the same company if requested
      if (shouldUpdateAll && otherAcousticians.length > 0) {
        const { error: bulkError } = await supabase
          .from('customers')
          .update({
            billing_street: editForm.billing_street || null,
            billing_location: editForm.billing_location || null,
            billing_country: editForm.billing_country === 'DE' ? 'Deutschland' : 'Österreich'
          })
          .in('id', otherAcousticians.map(customer => customer.id));
        
        if (bulkError) throw bulkError;
      }
      
      // Refresh customers list
      await loadCustomers();
      
      // Close modal
      setShowEditModal(false);
      setEditingCustomer(null);
      
      const successMessage = shouldUpdateAll 
        ? `Akustiker erfolgreich aktualisiert! Rechnungsadresse wurde auch für ${otherAcousticians.length} weitere Akustiker übernommen.`
        : 'Akustiker erfolgreich aktualisiert!';
      
      alert(successMessage);
      
    } catch (error) {
      console.error('Error updating customer:', error);
      alert('Fehler beim Aktualisieren des Akustikers: ' + error.message);
    }
  };

  const handleArchiveCustomer = async (customer) => {
    const label = customer.branch && customer.branch !== customer.company
      ? `${customer.company} – ${customer.branch}`
      : customer.company;
    if (!window.confirm(`Möchten Sie den Akustiker "${label}" wirklich archivieren?\n\nEr erscheint danach nicht mehr bei neuen Reparaturaufträgen.`)) {
      return;
    }
    try {
      const { error } = await supabase
        .from('customers')
        .update({ archived: true, updated_at: new Date().toISOString() })
        .eq('id', customer.id);
      if (error) throw error;
      await loadCustomers();
      alert('Akustiker erfolgreich archiviert.');
    } catch (error) {
      console.error('Error archiving customer:', error);
      alert('Fehler beim Archivieren: ' + error.message);
    }
  };

  const handleRestoreCustomer = async (customer) => {
    try {
      const { error } = await supabase
        .from('customers')
        .update({ archived: false, updated_at: new Date().toISOString() })
        .eq('id', customer.id);
      if (error) throw error;
      await loadCustomers();
      alert('Akustiker wiederhergestellt.');
    } catch (error) {
      console.error('Error restoring customer:', error);
      alert('Fehler beim Wiederherstellen: ' + error.message);
    }
  };

  const handleMarkDuplicateOk = async (customerOrGroup) => {
    const list = Array.isArray(customerOrGroup) ? customerOrGroup : [customerOrGroup];
    const ids = list.map((c) => c.id);
    const label = list.length === 1
      ? (list[0].branch && list[0].branch !== list[0].company
        ? `${list[0].company} – ${list[0].branch}`
        : list[0].company)
      : `${list.length} Einträge (${list[0].company})`;

    if (!window.confirm(
      `„${label}“ als in Ordnung markieren?\n\nDiese Einträge erscheinen danach nicht mehr unter „Ähnlich“.`
    )) {
      return;
    }

    try {
      const { error } = await supabase
        .from('customers')
        .update({ duplicate_ok: true, updated_at: new Date().toISOString() })
        .in('id', ids);
      if (error) throw error;
      await loadCustomers();
    } catch (error) {
      console.error('Error marking duplicate ok:', error);
      alert('Fehler beim Bestätigen: ' + error.message);
    }
  };

  const handleRefreshDuplicates = async () => {
    await loadCustomers();
  };

  return (
    <div style={{ fontFamily: 'Arial, sans-serif', background: '#fff', minHeight: '100vh' }}>
      {/* Header */}
      <header style={{ display: 'flex', alignItems: 'center', padding: '2rem 1rem 1rem 1rem', borderBottom: '1px solid #eee' }}>
        <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 80, marginRight: 24 }} />
        <h1 style={{ fontWeight: 400, color: '#1d426a', fontSize: '2rem', margin: 0 }}>Akustiker Verwaltung</h1>
      </header>
      
      {/* Breadcrumbs */}
      <div style={{ padding: '1rem 1rem 0.5rem 1rem', borderBottom: '1px solid #f0f0f0' }}>
        <nav style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '14px', color: '#666' }}>
          <button 
            onClick={() => navigate('/')}
            style={{ 
              background: 'none', 
              border: 'none', 
              color: '#1d426a', 
              cursor: 'pointer', 
              textDecoration: 'underline',
              fontSize: '14px',
              padding: '4px 8px',
              borderRadius: '4px',
              transition: 'background-color 0.2s'
            }}
            onMouseEnter={(e) => e.target.style.backgroundColor = '#f0f0f0'}
            onMouseLeave={(e) => e.target.style.backgroundColor = 'transparent'}
          >
            Startseite
          </button>
          <span style={{ color: '#999' }}>/</span>
          <span style={{ color: '#333', fontWeight: '500' }}>Akustiker</span>
        </nav>
      </div>

      {/* Main Content */}
      <div style={{ maxWidth: 1200, margin: '0 auto', padding: '2rem' }}>
        {/* Search and Controls */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            {/* Search */}
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                placeholder="Suche nach Name, Straße, Ort..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{
                  padding: '10px 16px',
                  border: '2px solid #e1e5e9',
                  borderRadius: '8px',
                  fontSize: '16px',
                  width: '300px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
            
            {/* Sort Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '14px', color: '#666' }}>Sortieren nach:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                style={{
                  padding: '8px 24px 8px 12px',
                  border: '2px solid #e1e5e9',
                  borderRadius: '6px',
                  fontSize: '14px'
                }}
              >
                <option value="company">Firma</option>
                <option value="branch">Filiale</option>
                <option value="contact_person">Ansprechpartner</option>
                <option value="street">Straße</option>
                <option value="location">Ort</option>
              </select>
              <button
                onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                style={{
                  padding: '8px 12px',
                  background: '#1d426a',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontSize: '14px'
                }}
              >
                {sortOrder === 'asc' ? '↑' : '↓'}
              </button>
            </div>
          </div>
          
          {/* Add New Akustiker / Archive / Duplicates Toggle */}
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button
              onClick={() => {
                setShowDuplicates(!showDuplicates);
                if (!showDuplicates) setShowArchived(false);
              }}
              style={{
                padding: '12px 20px',
                background: showDuplicates ? '#1d426a' : '#fff',
                color: showDuplicates ? 'white' : '#1d426a',
                border: '2px solid #1d426a',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '15px',
                fontWeight: '500'
              }}
            >
              {showDuplicates
                ? 'Liste anzeigen'
                : `Mehrfacheinträge anzeigen (${duplicateAnalysis.exactGroups.length + duplicateAnalysis.similarGroups.length})`}
            </button>
            {!showDuplicates && (
              <button
                onClick={() => setShowArchived(!showArchived)}
                style={{
                  padding: '12px 20px',
                  background: showArchived ? '#6c757d' : '#fff',
                  color: showArchived ? 'white' : '#1d426a',
                  border: '2px solid #1d426a',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontSize: '15px',
                  fontWeight: '500'
                }}
              >
                {showArchived
                  ? `Aktive anzeigen (${activeCustomersCount})`
                  : `Archivierte anzeigen (${archivedCustomersCount})`}
              </button>
            )}
            {!showArchived && !showDuplicates && (
              <button
                onClick={() => setShowAddAkustikerModal(true)}
                style={{
                  padding: '12px 24px',
                  background: '#28a745',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontSize: '16px',
                  fontWeight: '500',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                }}
              >
                <span style={{ fontSize: '20px' }}>+</span>
                Neuen Akustiker anlegen
              </button>
            )}
          </div>
        </div>

        {showDuplicates ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={handleRefreshDuplicates}
                title="Liste aktualisieren"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 14px',
                  background: '#fff',
                  color: '#1d426a',
                  border: '1px solid #1d426a',
                  borderRadius: 6,
                  cursor: 'pointer',
                  fontSize: 14,
                  fontWeight: 500
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M17.65 6.35A7.95 7.95 0 0 0 12 4V1L7 6l5 5V7c2.76 0 5 2.24 5 5a5 5 0 0 1-8.9 3.1L6.7 16.5A7.97 7.97 0 0 0 20 12c0-2.21-.9-4.21-2.35-5.65zM6 12c0-1.19.34-2.3.94-3.24L5.5 7.32A7.97 7.97 0 0 0 4 12c0 4.08 3.05 7.44 7 7.93v-2.02c-2.84-.48-5-2.94-5-5.91z"/>
                </svg>
                Aktualisieren
              </button>
            </div>
            <div>
              <h3 style={{ color: '#1d426a', margin: '0 0 0.5rem 0' }}>
                Sehr gleich (gleicher Name + Straße)
              </h3>
              <p style={{ color: '#666', margin: '0 0 1rem 0', fontSize: '14px' }}>
                Einträge mit identischem Firmennamen und gleicher Straße — sehr wahrscheinlich Doppelte.
              </p>
              {duplicateAnalysis.exactGroups.length === 0 ? (
                <div style={{ padding: '1.5rem', background: '#f8f9fa', borderRadius: 8, color: '#666' }}>
                  Keine exakten Mehrfacheinträge gefunden.
                </div>
              ) : (
                duplicateAnalysis.exactGroups.map((group, gIdx) => (
                  <div key={`exact-${gIdx}`} style={{
                    marginBottom: '1rem',
                    border: '1px solid #f5c2c7',
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: '#fff5f5'
                  }}>
                    <div style={{ padding: '10px 14px', background: '#f8d7da', fontWeight: 600, color: '#842029' }}>
                      {group.length}× {group[0].company} — {group[0].street}
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <tbody>
                        {group.map((customer) => (
                          <tr key={customer.id} style={{ borderTop: '1px solid #f0f0f0' }}>
                            <td style={{ padding: '10px 14px' }}>{customer.branch || '—'}</td>
                            <td style={{ padding: '10px 14px' }}>{customer.location || '—'}</td>
                            <td style={{ padding: '10px 14px' }}>
                              <div>{customer.country || '—'}</div>
                              {customer.ust_id ? (
                                <div style={{ fontSize: 12, color: '#555', marginTop: 2 }}>USt-ID: {customer.ust_id}</div>
                              ) : null}
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                              <button onClick={() => handleEditCustomer(customer)} style={{ marginRight: 8, padding: '4px 10px', border: '1px solid #1d426a', background: 'none', color: '#1d426a', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>Bearbeiten</button>
                              <button onClick={() => handleArchiveCustomer(customer)} style={{ padding: '4px 10px', border: '1px solid #dc3545', background: 'none', color: '#dc3545', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>Archivieren</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>

            <div>
              <h3 style={{ color: '#1d426a', margin: '0 0 0.5rem 0' }}>
                Ähnlich (ohne große Filialketten)
              </h3>
              <p style={{ color: '#666', margin: '0 0 1rem 0', fontSize: '14px' }}>
                Ähnliche Firmennamen mit wenigen Standorten. Ketten wie Langer (viele Filialen) werden ausgeblendet.
                Mit dem grünen Haken markieren Sie Einträge als in Ordnung — sie verschwinden dann aus dieser Liste.
              </p>
              {duplicateAnalysis.similarGroups.length === 0 ? (
                <div style={{ padding: '1.5rem', background: '#f8f9fa', borderRadius: 8, color: '#666' }}>
                  Keine ähnlichen Mehrfacheinträge gefunden.
                </div>
              ) : (
                duplicateAnalysis.similarGroups.map((group, gIdx) => (
                  <div key={`similar-${gIdx}`} style={{
                    marginBottom: '1rem',
                    border: '1px solid #ffe69c',
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: '#fffbeb'
                  }}>
                    <div style={{
                      padding: '10px 14px',
                      background: '#fff3cd',
                      fontWeight: 600,
                      color: '#664d03',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      flexWrap: 'wrap'
                    }}>
                      <span>{group.length} ähnliche Einträge — {group[0].company}</span>
                      <button
                        type="button"
                        onClick={() => handleMarkDuplicateOk(group)}
                        title="Gesamte Gruppe als in Ordnung markieren"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 10px',
                          background: '#28a745',
                          color: 'white',
                          border: 'none',
                          borderRadius: 4,
                          cursor: 'pointer',
                          fontSize: 12,
                          fontWeight: 600
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
                        </svg>
                        Gruppe OK
                      </button>
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#fff8e1', fontSize: 12, color: '#666' }}>
                          <th style={{ padding: '8px 14px', textAlign: 'left' }}>Firma</th>
                          <th style={{ padding: '8px 14px', textAlign: 'left' }}>Filiale</th>
                          <th style={{ padding: '8px 14px', textAlign: 'left' }}>Straße</th>
                          <th style={{ padding: '8px 14px', textAlign: 'left' }}>Ort</th>
                          <th style={{ padding: '8px 14px' }}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.map((customer) => (
                          <tr key={customer.id} style={{ borderTop: '1px solid #f0f0f0' }}>
                            <td style={{ padding: '10px 14px' }}>{customer.company}</td>
                            <td style={{ padding: '10px 14px' }}>{customer.branch || '—'}</td>
                            <td style={{ padding: '10px 14px' }}>{customer.street || '—'}</td>
                            <td style={{ padding: '10px 14px' }}>{customer.location || '—'}</td>
                            <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <button
                                type="button"
                                onClick={() => handleMarkDuplicateOk(customer)}
                                title="Passt so — nicht mehr als Duplikat anzeigen"
                                style={{
                                  marginRight: 8,
                                  padding: '4px 8px',
                                  border: '1px solid #28a745',
                                  background: '#e8f5e9',
                                  color: '#28a745',
                                  borderRadius: 4,
                                  cursor: 'pointer',
                                  verticalAlign: 'middle',
                                  display: 'inline-flex',
                                  alignItems: 'center'
                                }}
                              >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                                  <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
                                </svg>
                              </button>
                              <button onClick={() => handleEditCustomer(customer)} style={{ marginRight: 8, padding: '4px 10px', border: '1px solid #1d426a', background: 'none', color: '#1d426a', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>Bearbeiten</button>
                              <button onClick={() => handleArchiveCustomer(customer)} style={{ padding: '4px 10px', border: '1px solid #dc3545', background: 'none', color: '#dc3545', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>Archivieren</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <>
        {/* Results Count */}
        <div style={{ marginBottom: '1rem', color: '#666', fontSize: '14px' }}>
          {filteredAndSortedCustomers.length} von {showArchived ? archivedCustomersCount : activeCustomersCount}{' '}
          {showArchived ? 'archivierten' : 'aktiven'} Akustikern gefunden
        </div>

        {/* Akustiker List */}
        <div style={{ background: 'white', borderRadius: '8px', border: '1px solid #e0e0e0', overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: '#f8f9fa', borderBottom: '2px solid #dee2e6' }}>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Filiale
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Firma
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Ansprechpartner
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  E-Mail
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Straße
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Ort
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Land
                </th>
                <th style={{ padding: '16px', textAlign: 'center', fontWeight: '600', color: '#1d426a', borderBottom: '2px solid #dee2e6' }}>
                  Aktionen
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredAndSortedCustomers.map((customer, index) => (
                <tr 
                  key={customer.id || index}
                  style={{ 
                    borderBottom: '1px solid #f0f0f0',
                    backgroundColor: index % 2 === 0 ? '#fff' : '#f8f9fa'
                  }}
                >
                  <td style={{ padding: '16px', fontSize: '14px', color: '#333' }}>
                    {customer.branch || '-'}
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: '#333', fontWeight: '500' }}>
                    {customer.company || '-'}
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: '#666' }}>
                    {customer.contact_person || '-'}
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: customer.email || customer.invoice_email ? '#15803d' : '#ea580c' }}>
                    <div>Filiale: {customer.email || 'fehlt'}</div>
                    <div style={{ marginTop: 2 }}>Rechnung: {customer.invoice_email || 'fehlt'}</div>
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: '#333' }}>
                    {customer.street || '-'}
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: '#333' }}>
                    {customer.location || '-'}
                  </td>
                  <td style={{ padding: '16px', fontSize: '14px', color: '#333' }}>
                    <div>{customer.country || '-'}</div>
                    {customer.ust_id ? (
                      <div style={{ fontSize: 12, color: '#555', marginTop: 2 }}>USt-ID: {customer.ust_id}</div>
                    ) : null}
                  </td>
                  <td style={{ padding: '16px', textAlign: 'center' }}>
                    <div style={{ display: 'flex', justifyContent: 'center', gap: '4px' }}>
                      {!showArchived && (
                        <button
                          onClick={() => handleEditCustomer(customer)}
                          title="Bearbeiten"
                          style={{
                            background: 'none',
                            color: '#1d426a',
                            border: 'none',
                            cursor: 'pointer',
                            padding: '8px',
                            borderRadius: '4px',
                            transition: 'all 0.2s ease',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/>
                          </svg>
                        </button>
                      )}
                      {showArchived ? (
                        <button
                          onClick={() => handleRestoreCustomer(customer)}
                          title="Wiederherstellen"
                          style={{
                            background: '#28a745',
                            color: 'white',
                            border: 'none',
                            cursor: 'pointer',
                            padding: '6px 12px',
                            borderRadius: '4px',
                            fontSize: '12px',
                            fontWeight: '500'
                          }}
                        >
                          Wiederherstellen
                        </button>
                      ) : (
                        <button
                          onClick={() => handleArchiveCustomer(customer)}
                          title="Archivieren"
                          style={{
                            background: 'none',
                            color: '#dc3545',
                            border: '1px solid #dc3545',
                            cursor: 'pointer',
                            padding: '6px 10px',
                            borderRadius: '4px',
                            fontSize: '12px',
                            fontWeight: '500'
                          }}
                        >
                          Archivieren
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Empty State */}
        {filteredAndSortedCustomers.length === 0 && (
          <div style={{ 
            textAlign: 'center', 
            padding: '3rem', 
            color: '#666',
            background: '#f8f9fa',
            borderRadius: '8px',
            border: '1px solid #e0e0e0'
          }}>
            <div style={{ fontSize: '18px', marginBottom: '0.5rem' }}>Keine Akustiker gefunden</div>
            <div style={{ fontSize: '14px' }}>
              {searchTerm
                ? 'Versuchen Sie einen anderen Suchbegriff.'
                : showArchived
                  ? 'Keine archivierten Akustiker vorhanden.'
                  : 'Fügen Sie den ersten Akustiker hinzu.'}
            </div>
          </div>
        )}
          </>
        )}
      </div>

      {/* Add New Akustiker Modal */}
      <AddAkustikerModal
        isOpen={showAddAkustikerModal}
        onClose={() => setShowAddAkustikerModal(false)}
        onSubmit={handleAddAkustiker}
        newAkustiker={newAkustiker}
        setNewAkustiker={setNewAkustiker}
      />

      {/* Edit Akustiker Modal */}
      {showEditModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 2000
        }}>
          <div style={{
            background: 'white',
            borderRadius: '8px',
            padding: '2rem',
            width: '90%',
            maxWidth: '500px',
            maxHeight: '90vh',
            overflowY: 'auto'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h2 style={{ margin: 0, color: '#1d426a' }}>Akustiker bearbeiten</h2>
              <button
                onClick={() => setShowEditModal(false)}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '24px',
                  cursor: 'pointer',
                  color: '#666'
                }}
              >
                ×
              </button>
            </div>
            
            <form onSubmit={(e) => { e.preventDefault(); handleUpdateCustomer(); }}>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Filiale*
                </label>
                <input
                  type="text"
                  value={editForm.branch}
                  onChange={(e) => setEditForm(prev => ({ ...prev, branch: e.target.value }))}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Firma*
                </label>
                <input
                  type="text"
                  value={editForm.company}
                  onChange={(e) => setEditForm(prev => ({ ...prev, company: e.target.value }))}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Straße*
                </label>
                <input
                  type="text"
                  value={editForm.street}
                  onChange={(e) => setEditForm(prev => ({ ...prev, street: e.target.value }))}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Ort*
                </label>
                <input
                  type="text"
                  value={editForm.location}
                  onChange={(e) => setEditForm(prev => ({ ...prev, location: e.target.value }))}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Ansprechpartner
                </label>
                <input
                  type="text"
                  value={editForm.contact_person}
                  onChange={(e) => setEditForm(prev => ({ ...prev, contact_person: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Filial-E-Mail (für KV)
                </label>
                <input
                  type="email"
                  value={editForm.email}
                  onChange={(e) => setEditForm(prev => ({ ...prev, email: e.target.value }))}
                  placeholder="filiale@firma.de"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Rechnungs-E-Mail
                </label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="email"
                    value={editForm.invoice_email || ''}
                    onChange={(e) => setEditForm(prev => ({ ...prev, invoice_email: e.target.value }))}
                    placeholder="rechnung@firma.de"
                    style={{
                      flex: 1,
                      padding: '10px 12px',
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setEditForm((prev) => ({ ...prev, invoice_email: prev.email || '' }))}
                    disabled={!editForm.email}
                    title="Filial-E-Mail in Rechnungs-E-Mail übernehmen"
                    style={{
                      padding: '10px 12px',
                      border: '1px solid #d1d5db',
                      borderRadius: 4,
                      background: '#fff',
                      color: '#1d426a',
                      cursor: editForm.email ? 'pointer' : 'not-allowed',
                      whiteSpace: 'nowrap',
                      fontSize: 13
                    }}
                  >
                    = Filiale
                  </button>
                </div>
              </div>
              
              <div style={{ marginBottom: '1.5rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                  Land*
                </label>
                <select
                  value={editForm.country}
                  onChange={(e) => setEditForm(prev => ({ ...prev, country: e.target.value }))}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    border: '1px solid #ddd',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                >
                  <option value="DE">Deutschland</option>
                  <option value="AT">Österreich</option>
                </select>
              </div>
              
              {/* Billing Address Section */}
              <div style={{ 
                margin: '2rem 0 1.5rem 0',
                borderTop: '1px solid #e9ecef',
                paddingTop: '1.5rem'
              }}>
                <div style={{ 
                  display: 'flex', 
                  justifyContent: 'space-between', 
                  alignItems: 'center', 
                  marginBottom: '1rem' 
                }}>
                  <h3 style={{ 
                    margin: 0, 
                    fontSize: '16px', 
                    color: '#666', 
                    fontWeight: '500' 
                  }}>
                    Rechnungsadresse
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setEditForm(prev => ({
                        ...prev,
                        billing_street: prev.street,
                        billing_location: prev.location,
                        billing_country: prev.country
                      }));
                    }}
                    style={{
                      padding: '6px 12px',
                      background: '#f8f9fa',
                      color: '#495057',
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '12px',
                      transition: 'all 0.2s ease'
                    }}
                    onMouseEnter={(e) => {
                      e.target.style.background = '#e9ecef';
                      e.target.style.transform = 'scale(1.02)';
                    }}
                    onMouseLeave={(e) => {
                      e.target.style.background = '#f8f9fa';
                      e.target.style.transform = 'scale(1)';
                    }}
                  >
                    📋 Hauptadresse kopieren
                  </button>
                </div>
                
                <div style={{ marginBottom: '1rem' }}>
                  <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                    Straße
                  </label>
                  <input
                    type="text"
                    value={editForm.billing_street}
                    onChange={(e) => setEditForm(prev => ({ ...prev, billing_street: e.target.value }))}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
                
                <div style={{ marginBottom: '1rem' }}>
                  <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                    Ort
                  </label>
                  <input
                    type="text"
                    value={editForm.billing_location}
                    onChange={(e) => setEditForm(prev => ({ ...prev, billing_location: e.target.value }))}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
                
                <div style={{ marginBottom: '1rem' }}>
                  <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                    Rechnungsland *
                  </label>
                  <select
                    value={editForm.billing_country}
                    onChange={(e) => setEditForm(prev => ({ ...prev, billing_country: e.target.value }))}
                    required
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      border: editForm.billing_country ? '1px solid #ddd' : '1px solid #dc3545',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  >
                    <option value="">— bitte wählen —</option>
                    <option value="DE">Deutschland</option>
                    <option value="AT">Österreich</option>
                  </select>
                </div>

                <div style={{ marginBottom: '1rem' }}>
                  <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                    USt-ID-Nr{editForm.billing_country === 'AT' ? ' *' : ''}
                  </label>
                  <input
                    type="text"
                    value={editForm.ust_id || ''}
                    onChange={(e) => setEditForm(prev => ({ ...prev, ust_id: e.target.value }))}
                    placeholder={editForm.billing_country === 'AT' ? 'ATU12345678' : 'z. B. DE285394860'}
                    required={editForm.billing_country === 'AT'}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
              </div>
              
              <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  style={{
                    padding: '10px 20px',
                    background: '#6c757d',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    cursor: 'pointer'
                  }}
                >
                  Abbrechen
                </button>
                <button
                  type="submit"
                  style={{
                    padding: '10px 20px',
                    background: '#1d426a',
                    color: 'white',
                    border: 'none',
                    borderRadius: '6px',
                    cursor: 'pointer'
                  }}
                >
                  Aktualisieren
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

// Add New Akustiker Modal Component
const AddAkustikerModal = ({ isOpen, onClose, onSubmit, newAkustiker, setNewAkustiker }) => {
  if (!isOpen) return null;
  
  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit();
  };
  
  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0, 0, 0, 0.5)',
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
      zIndex: 2000
    }}>
      <div style={{
        background: 'white',
        borderRadius: '8px',
        padding: '2rem',
        width: '90%',
        maxWidth: '500px',
        maxHeight: '90vh',
        overflowY: 'auto'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
          <h2 style={{ margin: 0, color: '#1d426a' }}>Neuen Akustiker anlegen</h2>
          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              fontSize: '24px',
              cursor: 'pointer',
              color: '#666'
            }}
          >
            ×
          </button>
        </div>
        
        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Filiale *
            </label>
            <input
              type="text"
              value={newAkustiker.branch}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, branch: e.target.value }))}
              required
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Firma *
            </label>
            <input
              type="text"
              value={newAkustiker.company}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, company: e.target.value }))}
              required
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Straße *
            </label>
            <input
              type="text"
              value={newAkustiker.street}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, street: e.target.value }))}
              required
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Ort *
            </label>
            <input
              type="text"
              value={newAkustiker.location}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, location: e.target.value }))}
              required
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Ansprechpartner
            </label>
            <input
              type="text"
              value={newAkustiker.contact_person}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, contact_person: e.target.value }))}
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>

          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Filial-E-Mail (für KV)
            </label>
            <input
              type="email"
              value={newAkustiker.email || ''}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, email: e.target.value }))}
              placeholder="filiale@firma.de"
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>

          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Rechnungs-E-Mail
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="email"
                value={newAkustiker.invoice_email || ''}
                onChange={(e) => setNewAkustiker(prev => ({ ...prev, invoice_email: e.target.value }))}
                placeholder="rechnung@firma.de"
                style={{
                  flex: 1,
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
              <button
                type="button"
                onClick={() => setNewAkustiker((prev) => ({ ...prev, invoice_email: prev.email || '' }))}
                disabled={!newAkustiker.email}
                style={{
                  padding: '10px 12px',
                  border: '1px solid #d1d5db',
                  borderRadius: 4,
                  background: '#fff',
                  color: '#1d426a',
                  cursor: newAkustiker.email ? 'pointer' : 'not-allowed',
                  whiteSpace: 'nowrap',
                  fontSize: 13
                }}
              >
                = Filiale
              </button>
            </div>
          </div>
          
          <div style={{ marginBottom: '1.5rem' }}>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
              Land *
            </label>
            <select
              value={newAkustiker.country}
              onChange={(e) => setNewAkustiker(prev => ({ ...prev, country: e.target.value }))}
              required
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            >
              <option value="DE">Deutschland</option>
              <option value="AT">Österreich</option>
            </select>
          </div>
          
          {/* Billing Address Section */}
          <div style={{ 
            margin: '2rem 0 1.5rem 0',
            borderTop: '1px solid #e9ecef',
            paddingTop: '1.5rem'
          }}>
            <div style={{ 
              display: 'flex', 
              justifyContent: 'space-between', 
              alignItems: 'center', 
              marginBottom: '1rem' 
            }}>
              <h3 style={{ 
                margin: 0, 
                fontSize: '16px', 
                color: '#666', 
                fontWeight: '500' 
              }}>
                Rechnungsadresse
              </h3>
              <button
                type="button"
                onClick={() => {
                  setNewAkustiker(prev => ({
                    ...prev,
                    billing_street: prev.street,
                    billing_location: prev.location,
                    billing_country: prev.country
                  }));
                }}
                style={{
                  padding: '6px 12px',
                  background: '#f8f9fa',
                  color: '#495057',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '12px',
                  transition: 'all 0.2s ease'
                }}
                onMouseEnter={(e) => {
                  e.target.style.background = '#e9ecef';
                  e.target.style.transform = 'scale(1.02)';
                }}
                onMouseLeave={(e) => {
                  e.target.style.background = '#f8f9fa';
                  e.target.style.transform = 'scale(1)';
                }}
              >
                📋 Hauptadresse kopieren
              </button>
            </div>
            
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                Straße
              </label>
              <input
                type="text"
                value={newAkustiker.billing_street}
                onChange={(e) => setNewAkustiker(prev => ({ ...prev, billing_street: e.target.value }))}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
            
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                Ort
              </label>
              <input
                type="text"
                value={newAkustiker.billing_location}
                onChange={(e) => setNewAkustiker(prev => ({ ...prev, billing_location: e.target.value }))}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
            
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                Rechnungsland *
              </label>
              <select
                value={newAkustiker.billing_country}
                onChange={(e) => setNewAkustiker(prev => ({ ...prev, billing_country: e.target.value }))}
                required
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: newAkustiker.billing_country ? '1px solid #ddd' : '1px solid #dc3545',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              >
                <option value="">— bitte wählen —</option>
                <option value="DE">Deutschland</option>
                <option value="AT">Österreich</option>
              </select>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', textAlign: 'left' }}>
                USt-ID-Nr{newAkustiker.billing_country === 'AT' ? ' *' : ''}
              </label>
              <input
                type="text"
                value={newAkustiker.ust_id}
                onChange={(e) => setNewAkustiker(prev => ({ ...prev, ust_id: e.target.value }))}
                placeholder={newAkustiker.billing_country === 'AT' ? 'ATU12345678' : 'z. B. DE285394860'}
                required={newAkustiker.billing_country === 'AT'}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          </div>
          
          <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '10px 20px',
                background: '#6c757d',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer'
              }}
            >
              Abbrechen
            </button>
            <button
              type="submit"
              style={{
                padding: '10px 20px',
                background: '#28a745',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer'
              }}
            >
              Akustiker anlegen
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// Erstellte Reperaturaufträge Page Component
const REPAIR_LIST_FILTERS_KEY = 'fa_repair_orders_list_filters';

function loadRepairListFilters() {
  try {
    const raw = sessionStorage.getItem(REPAIR_LIST_FILTERS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveRepairListFilters(filters) {
  try {
    sessionStorage.setItem(REPAIR_LIST_FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // ignore
  }
}

const ErstellteReperaturauftragePage = ({ userRole = 'mitarbeiter' }) => {
  const navigate = useNavigate();
  const savedFiltersRef = useRef(loadRepairListFilters());
  const savedFilters = savedFiltersRef.current;

  const [repairOrders, setRepairOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState(savedFilters?.searchTerm ?? '');
  const [sortBy, setSortBy] = useState(savedFilters?.sortBy ?? 'werkstattausgang');
  const [sortOrder, setSortOrder] = useState(savedFilters?.sortOrder ?? 'desc');
  const [expandedRows, setExpandedRows] = useState(new Set());
  const [viewingOrder, setViewingOrder] = useState(null);
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewPdfUrl, setViewPdfUrl] = useState('');
  const [viewPdfName, setViewPdfName] = useState('');
  const [viewPdfLoading, setViewPdfLoading] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingOrder, setDeletingOrder] = useState(null);
  const [showArchived, setShowArchived] = useState(savedFilters?.showArchived ?? false);
  const [mailTarget, setMailTarget] = useState(null);
  
  // Pagination State
  const [currentPage, setCurrentPage] = useState(savedFilters?.currentPage ?? 1);
  const [itemsPerPage, setItemsPerPage] = useState(savedFilters?.itemsPerPage ?? 8);
  
  // Success Modal State
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  
  // Hover State
  const [hoveredButton, setHoveredButton] = useState(null);
  
  // Date Filtering State
  const [dateFilterField, setDateFilterField] = useState(savedFilters?.dateFilterField ?? 'werkstattausgang');
  const [dateFrom, setDateFrom] = useState(savedFilters?.dateFrom ?? '');
  const [dateTo, setDateTo] = useState(savedFilters?.dateTo ?? '');
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const [selectedYear, setSelectedYear] = useState(savedFilters?.selectedYear ?? new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(savedFilters?.selectedMonth ?? new Date().getMonth() + 1);
  
  // Company Filtering State
  const [selectedCompany, setSelectedCompany] = useState(savedFilters?.selectedCompany ?? '');
  const [companySearchTerm, setCompanySearchTerm] = useState('');
  const [showCompanyDropdown, setShowCompanyDropdown] = useState(false);
  const [selectedBranch, setSelectedBranch] = useState(savedFilters?.selectedBranch ?? '');
  
  // Invoice Status Filtering State
  const [showOnlyUnused, setShowOnlyUnused] = useState(savedFilters?.showOnlyUnused ?? false);
  
  // Selection State
  const [selectedOrders, setSelectedOrders] = useState(new Set());
  const [selectAll, setSelectAll] = useState(false);
  const skipPageResetRef = useRef(true);

  const getOrderInvoiceNumber = (order) =>
    order.invoice_items?.[0]?.invoice?.invoice_number || null;

  // Only block when an actual invoice link exists (orphan draft flags without invoice_items are ignored)
  const isOrderAlreadyBilled = (order) => !!getOrderInvoiceNumber(order);

  const explainBillingBlock = (order) => {
    const nr = getOrderInvoiceNumber(order);
    if (nr) {
      return `Verrechnung blockiert: Dieser Auftrag ist bereits in Rechnung ${nr} enthalten.\n\nTipp: Unter „Erstellte Rechnungen“ nach ${nr} suchen — Entwurf bearbeiten oder Auftrag dort entfernen.`;
    }
    return 'Verrechnung blockiert: Dieser Auftrag ist bereits einer Rechnung zugeordnet.';
  };

  // Load repair orders from Supabase
  const loadRepairOrders = async () => {
    try {
      setLoading(true);
      const data = await fetchAllPages(() =>
        supabase
          .from('repair_orders')
          .select(`
            *,
            customers (
              id,
              company,
              branch,
              street,
              location,
              country,
              email,
              invoice_email
            ),
            invoice_items!repair_order_id (
              invoice:invoices (
                invoice_number
              )
            )
          `)
          .eq('archived', showArchived)
          .order('created_at', { ascending: false })
      );

      setRepairOrders(data);
    } catch (error) {
      console.error('Error loading repair orders:', error);
      alert('Fehler beim Laden der Reparaturaufträge');
    } finally {
      setLoading(false);
    }
  };

  // Reload repair orders when archive toggle changes
  useEffect(() => {
    loadRepairOrders();
  }, [showArchived]);

  useEffect(() => {
    loadRepairOrders();
  }, []);

  // Reset pagination when filters change (not on initial restore)
  useEffect(() => {
    if (skipPageResetRef.current) {
      skipPageResetRef.current = false;
      return;
    }
    setCurrentPage(1);
  }, [searchTerm, dateFrom, dateTo, dateFilterField, selectedCompany, selectedBranch, showOnlyUnused]);

  // Suchmaske merken (zurück aus Bearbeiten / Browser-Zurück)
  useEffect(() => {
    saveRepairListFilters({
      searchTerm,
      sortBy,
      sortOrder,
      dateFilterField,
      dateFrom,
      dateTo,
      selectedCompany,
      selectedBranch,
      showOnlyUnused,
      showArchived,
      currentPage,
      itemsPerPage,
      selectedYear,
      selectedMonth
    });
  }, [
    searchTerm, sortBy, sortOrder, dateFilterField, dateFrom, dateTo,
    selectedCompany, selectedBranch, showOnlyUnused, showArchived,
    currentPage, itemsPerPage, selectedYear, selectedMonth
  ]);
  

  // Toggle row expansion
  const toggleRow = (orderId) => {
    const newExpanded = new Set(expandedRows);
    if (newExpanded.has(orderId)) {
      newExpanded.delete(orderId);
    } else {
      newExpanded.add(orderId);
    }
    setExpandedRows(newExpanded);
  };

  // PDF-Vorschau für Reparaturauftrag / KV
  const closeViewModal = () => {
    if (viewPdfUrl) URL.revokeObjectURL(viewPdfUrl);
    setViewPdfUrl('');
    setViewPdfName('');
    setViewPdfLoading(false);
    setViewingOrder(null);
    setShowViewModal(false);
  };

  const handleViewOrder = async (order) => {
    if (viewPdfUrl) URL.revokeObjectURL(viewPdfUrl);
    setViewingOrder(order);
    setShowViewModal(true);
    setViewPdfLoading(true);
    setViewPdfUrl('');
    setViewPdfName(`KV ${order?.kommission || ''}`.trim());
    try {
      const { base64, filename } = await buildKvPdfAttachment(order);
      const { objectUrl } = pdfBase64ToObjectUrl(base64);
      setViewPdfUrl(objectUrl);
      if (filename) setViewPdfName(filename);
    } catch (e) {
      alert('PDF-Vorschau fehlgeschlagen: ' + (e.message || e));
      closeViewModal();
    } finally {
      setViewPdfLoading(false);
    }
  };

  // Edit repair order
  const handleEditOrder = (orderId) => {
    navigate(`/reperaturauftrag?edit=${orderId}`);
  };

  const handleDuplicateOrder = (orderId) => {
    navigate(`/reperaturauftrag?duplicate=${orderId}`);
  };


  // Delete repair order
  const handleDeleteOrder = (order) => {
    setDeletingOrder(order);
    setShowDeleteModal(true);
  };

  // Confirm delete
  const confirmDelete = async () => {
    try {
      const { error } = await supabase
        .from('repair_orders')
        .update({ archived: true })
        .eq('id', deletingOrder.id);

      if (error) throw error;

      setSuccessMessage('Reparaturauftrag erfolgreich archiviert!');
      setShowSuccessModal(true);
      setShowDeleteModal(false);
      setDeletingOrder(null);
      loadRepairOrders(); // Refresh the list
    } catch (error) {
      console.error('Error archiving repair order:', error);
      alert('Fehler beim Archivieren des Reparaturauftrags');
    }
  };

  // Toggle archived view
  const toggleArchived = () => {
    setShowArchived(!showArchived);
  };

  // Helper function for date filtering - must be defined before filtering logic
  const getDateFieldValue = (order, field) => {
    switch (field) {
      case 'werkstattausgang':
        return order.werkstattausgang;
      case 'werkstatteingang':
        return order.werkstatteingang;
      case 'gesendet_an_werkstatt':
        return order.gesendet_an_werkstatt;
      default:
        return order.werkstattausgang;
    }
  };

  // Filter and sort repair orders
  const filteredAndSortedOrders = repairOrders
    .filter(order => {
      // Search filter
      const searchLower = searchTerm.toLowerCase();
      const matchesSearch = !searchTerm || (
        order.kommission?.toLowerCase().includes(searchLower) ||
        order.hersteller?.toLowerCase().includes(searchLower) ||
        order.geraetetyp?.toLowerCase().includes(searchLower) ||
        order.seriennummer?.toLowerCase().includes(searchLower) ||
        order.customers?.company?.toLowerCase().includes(searchLower) ||
        order.customers?.branch?.toLowerCase().includes(searchLower)
      );

      // Date filter
      const orderDate = getDateFieldValue(order, dateFilterField);
      const matchesDateFilter = (!dateFrom && !dateTo) || (
        orderDate && 
        (!dateFrom || orderDate >= dateFrom) &&
        (!dateTo || orderDate <= dateTo)
      );

      // Company filter
      const matchesCompanyFilter = !selectedCompany || 
        order.customers?.company === selectedCompany;

      // Branch / Filiale filter
      const matchesBranchFilter = !selectedBranch ||
        order.customers?.branch === selectedBranch;

      // Invoice status filter (show only unused)
      const matchesInvoiceStatusFilter = !showOnlyUnused || !order.invoice_status;

      // Werkstattausgang filter - only require Werkstattausgang for date/firma filters, not for search
      const hasDateOrCompanyFilters = dateFrom || dateTo || selectedCompany || selectedBranch || showOnlyUnused;
      const hasWerkstattausgang = order.werkstattausgang && order.werkstattausgang.trim() !== '';
      const matchesWerkstattausgangFilter = !hasDateOrCompanyFilters || hasWerkstattausgang;

      return matchesSearch && matchesDateFilter && matchesCompanyFilter && matchesBranchFilter && matchesInvoiceStatusFilter && matchesWerkstattausgangFilter;
    })
    .sort((a, b) => {
      let aValue, bValue;

      // Handle nested customer fields
      if (sortBy === 'customers.company') {
        aValue = a.customers?.company;
        bValue = b.customers?.company;
      } else if (sortBy === 'customers.branch') {
        aValue = a.customers?.branch;
        bValue = b.customers?.branch;
      } else {
        aValue = a[sortBy];
        bValue = b[sortBy];
      }

      // Handle date fields
      if (sortBy === 'created_at' || sortBy === 'werkstattausgang' || sortBy === 'werkstatteingang') {
        // Handle null/empty values for date fields
        if (!aValue && !bValue) return 0;
        if (!aValue) return sortOrder === 'asc' ? 1 : -1; // null values go to end when asc, start when desc
        if (!bValue) return sortOrder === 'asc' ? -1 : 1;
        
        aValue = new Date(aValue);
        bValue = new Date(bValue);
      }

      // Handle null/empty values for text fields
      if (!aValue && !bValue) return 0;
      if (!aValue) return sortOrder === 'asc' ? 1 : -1;
      if (!bValue) return sortOrder === 'asc' ? -1 : 1;

      // Convert to lowercase for text comparison
      if (typeof aValue === 'string') aValue = aValue.toLowerCase();
      if (typeof bValue === 'string') bValue = bValue.toLowerCase();

      if (aValue < bValue) return sortOrder === 'asc' ? -1 : 1;
      if (aValue > bValue) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

  
  // Selection handlers (defined after filteredAndSortedOrders)
  const selectableOrders = filteredAndSortedOrders.filter((order) => !isOrderAlreadyBilled(order));

  const handleSelectOrder = (order) => {
    if (isOrderAlreadyBilled(order)) {
      alert(explainBillingBlock(order));
      return;
    }

    const newSelected = new Set(selectedOrders);
    if (newSelected.has(order.id)) {
      newSelected.delete(order.id);
    } else {
      newSelected.add(order.id);
    }
    setSelectedOrders(newSelected);
    
    // Update selectAll state based on current selection of selectable rows
    setSelectAll(
      selectableOrders.length > 0
      && selectableOrders.every((o) => newSelected.has(o.id))
    );
  };
  
  const handleSelectAll = () => {
    if (selectAll) {
      setSelectedOrders(new Set());
      setSelectAll(false);
    } else {
      const allOrderIds = new Set(selectableOrders.map(order => order.id));
      setSelectedOrders(allOrderIds);
      setSelectAll(allOrderIds.size > 0);
    }
  };
  
  // Pagination calculations
  const totalItems = filteredAndSortedOrders.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage) || 1);
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const filteredRepairOrders = filteredAndSortedOrders.slice(startIndex, endIndex);

  useEffect(() => {
    if (currentPage !== safePage) setCurrentPage(safePage);
  }, [currentPage, safePage]);
  
  // Update selection when filters change - keep only valid selectable selections
  useEffect(() => {
    const validOrderIds = new Set(
      filteredAndSortedOrders
        .filter((order) => !isOrderAlreadyBilled(order))
        .map(order => order.id)
    );
    const validSelections = new Set([...selectedOrders].filter(id => validOrderIds.has(id)));
    
    if (validSelections.size !== selectedOrders.size) {
      setSelectedOrders(validSelections);
    }
    setSelectAll(
      validOrderIds.size > 0
      && [...validOrderIds].every((id) => validSelections.has(id))
    );
  }, [filteredAndSortedOrders]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSort = (field) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
    setCurrentPage(1); // Reset to first page when sorting changes
  };

  const handlePageChange = (page) => {
    setCurrentPage(page);
  };

  const handleItemsPerPageChange = (newItemsPerPage) => {
    setItemsPerPage(newItemsPerPage);
    setCurrentPage(1); // Reset to first page when changing items per page
  };

  // Smart pagination logic with ellipsis
  const getPaginationItems = () => {
    const items = [];
    
    if (totalPages <= 5) {
      // Show all pages if 5 or fewer
      for (let i = 1; i <= totalPages; i++) {
        items.push(i);
      }
    } else {
      // Always show first page
      items.push(1);
      
      if (currentPage > 3) {
        items.push('...');
      }
      
      // Show pages around current page
      const start = Math.max(2, currentPage - 1);
      const end = Math.min(totalPages - 1, currentPage + 1);
      
      for (let i = start; i <= end; i++) {
        if (i !== 1 && i !== totalPages) {
          items.push(i);
        }
      }
      
      if (currentPage < totalPages - 2) {
        items.push('...');
      }
      
      // Always show last page
      if (totalPages > 1) {
        items.push(totalPages);
      }
    }
    
    return items;
  };

  const formatDate = (dateString) => {
    if (!dateString) return '-';
    return new Date(dateString).toLocaleDateString('de-DE');
  };

  const formatDateTime = (dateString) => {
    if (!dateString) return '-';
    return new Date(dateString).toLocaleString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const formatPrice = (price) => {
    if (price === null || price === undefined) return '-';
    return `${parseFloat(price).toFixed(2).replace('.', ',')} €`;
  };

  // Date filtering helper functions
  const handleMonthSelection = (year, month) => {
    // First day of the selected month (month-1 because JS months are 0-indexed)
    const startOfMonth = new Date(year, month - 1, 1);
    
    // Last day of the selected month: go to NEXT month, then day 0 = last day of current month
    const endOfMonth = new Date(year, month, 0);
    
    // Convert to YYYY-MM-DD format using local date methods to avoid timezone issues
    const startDateString = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDateString = `${year}-${String(month).padStart(2, '0')}-${String(endOfMonth.getDate()).padStart(2, '0')}`;
    
    // Debug logging to see what dates we're setting
    console.log(`Month selection: ${month}/${year}`);
    console.log('Start date:', startDateString, '(should be first day of month)');
    console.log('End date:', endDateString, '(should be last day of month)');
    console.log('End of month calculation:', endOfMonth.getDate(), 'days in month');
    
    setDateFrom(startDateString);
    setDateTo(endDateString);
    setShowMonthPicker(false);
  };

  const clearDateFilter = () => {
    setDateFrom('');
    setDateTo('');
  };

  // Get unique companies from repair orders for filter dropdown
  const getUniqueCompanies = (searchFilter = '') => {
    const companies = repairOrders
      .map(order => order.customers?.company)
      .filter(company => company && company.trim() !== '') // Remove empty/null companies
      .filter(company => 
        searchFilter === '' || 
        company.toLowerCase().includes(searchFilter.toLowerCase())
      ) // Filter by search term
      .sort(); // Sort alphabetically
    
    return [...new Set(companies)]; // Remove duplicates
  };

  // Handle company selection from dropdown
  const handleCompanySelect = (company) => {
    setSelectedCompany(company);
    setCompanySearchTerm(company);
    setShowCompanyDropdown(false);
    setSelectedBranch('');
  };

  // Handle company search input
  const handleCompanySearchChange = (value) => {
    setCompanySearchTerm(value);
    if (value === '') {
      setSelectedCompany('');
      setSelectedBranch('');
    }
  };

  // Clear company filter
  const clearCompanyFilter = () => {
    setSelectedCompany('');
    setCompanySearchTerm('');
    setShowCompanyDropdown(false);
    setSelectedBranch('');
  };

  const getUniqueBranches = () => {
    const source = selectedCompany
      ? repairOrders.filter((order) => order.customers?.company === selectedCompany)
      : repairOrders;
    return [...new Set(
      source
        .map((order) => order.customers?.branch)
        .filter((branch) => branch && branch.trim() !== '')
    )].sort((a, b) => a.localeCompare(b, 'de'));
  };

  const handleCreateInvoiceFromSelection = () => {
    const selected = repairOrders.filter((order) => selectedOrders.has(order.id));
    const available = selected.filter((order) => !isOrderAlreadyBilled(order));
    const blocked = selected.filter((order) => isOrderAlreadyBilled(order));

    if (blocked.length > 0) {
      const examples = blocked.slice(0, 3).map((order) => {
        const nr = getOrderInvoiceNumber(order);
        return nr ? `${order.kommission || 'ohne Komm.'} → Re ${nr}` : (order.kommission || order.id);
      }).join('\n');
      alert(
        `Verrechnung blockiert: ${blocked.length} ausgewählte Auftrag/Aufträge sind bereits verrechnet oder im Entwurf.\n\nBeispiele:\n${examples}`
      );
      return;
    }

    if (available.length === 0) {
      alert('Keine verrechenbaren Aufträge ausgewählt.');
      return;
    }

    // Eine Rechnung für die gesamte Auswahl (Filiale-Filter in der Liste reicht zum Eingrenzen)
    const params = new URLSearchParams();
    params.set('orders', available.map((o) => o.id).join(','));
    if (dateFrom) params.set('periodStart', dateFrom);
    if (dateTo) params.set('periodEnd', dateTo);
    window.location.href = `/rechnung-erstellen?${params.toString()}`;
  };

  if (loading) {
    return (
      <div style={{ 
        height: '80vh', 
        display: 'flex', 
        flexDirection: 'column', 
        justifyContent: 'center', 
        alignItems: 'center', 
        gap: '20px' 
      }}>
        {/* Animated Loading Spinner */}
        <div 
          className="loading-spinner"
          style={{
            width: '40px',
            height: '40px',
            border: '4px solid #f3f3f3',
            borderTop: '4px solid #1d426a',
            borderRadius: '50%'
          }}
        ></div>
        <div style={{ fontSize: '18px', color: '#666', fontWeight: '500' }}>
          Lade Reparaturaufträge...
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '2rem', maxWidth: 1600, margin: '0 auto' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'left', marginBottom: '2rem', textAlign: 'left' }}>
        <div>
          <h1 style={{ margin: 0, color: '#1d426a', fontSize: '2rem' }}>
            {showArchived ? 'Archivierte Reparaturaufträge' : 'Erstellte Reparaturaufträge'}
          </h1>
          <p style={{ margin: '0.5rem 0 0 0', color: '#666' }}>
            {showArchived 
              ? 'Alle archivierten Reparaturaufträge anzeigen' 
              : 'Alle gespeicherten Reparaturaufträge verwalten und einsehen'
            }
            <span style={{ marginLeft: '0.25rem', fontWeight: '500', color: '#1d426a' }}>
              ({repairOrders.length} {showArchived ? 'archiviert' : 'aktiv'}).
            </span>
          </p>
        </div>
        <div style={{ display: 'flex', gap: '12px' }}>
          <button
            onClick={toggleArchived}
            style={{
              padding: '8px 16px',
              height: '40px',
              background: hoveredButton === 'archiv' 
                ? (showArchived ? '#2a5a8a' : '#5a6268')
                : (showArchived ? '#1d426a' : '#6c757d'),
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'all 0.2s ease'
            }}
            onMouseEnter={(e) => {
              e.target.style.transform = 'scale(1.05)';
              setHoveredButton('archiv');
            }}
            onMouseLeave={(e) => {
              e.target.style.transform = 'scale(1)';
              setHoveredButton(null);
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M20,21H4V10H6V19H18V10H20V21M20,3H4V8H20V3M6,5V6H18V5H6Z"/>
            </svg>
            {showArchived ? 'Aktive Reparaturaufträge anzeigen' : 'Archiv anzeigen'}
          </button>
          <button
            onClick={() => window.location.href = '/erstellte-reperaturauftrage'}
            onMouseEnter={(e) => {
              e.target.style.transform = 'scale(1.05)';
              setHoveredButton('reparaturauftrage');
            }}
            onMouseLeave={(e) => {
              e.target.style.transform = 'scale(1)';
              setHoveredButton(null);
            }}
            style={{
              padding: '10px 20px',
              height: '40px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: hoveredButton === 'reparaturauftrage' ? '#5a6268' : '#6c757d',
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '14px',
              transition: 'all 0.2s ease',
              marginRight: '10px'
            }}
          >
            Zurück zu den Reparaturaufträgen
          </button>
          <button
            onClick={() => window.location.href = '/'}
            onMouseEnter={(e) => {
              e.target.style.transform = 'scale(1.05)';
              setHoveredButton('hauptmenu');
            }}
            onMouseLeave={(e) => {
              e.target.style.transform = 'scale(1)';
              setHoveredButton(null);
            }}
            style={{
              padding: '10px 20px',
              height: '40px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: hoveredButton === 'hauptmenu' ? '#5a6268' : '#6c757d',
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '14px',
              transition: 'all 0.2s ease'
            }}
          >
            Zurück zum Hauptmenü
          </button>
        </div>
      </div>


      {/* Search and Sort Controls */}
      <div style={{ 
        background: 'white', 
        border: '1px solid #e0e0e0', 
        borderRadius: 8, 
        padding: '1.5rem',
        marginBottom: '2rem',
        boxShadow: '0 1px 4px #0001'
      }}>
        {/* First Row: Search */}
        <div style={{ marginBottom: '1rem' }}>
          <div style={{ flex: 1, minWidth: 300 }}>
            <input
              type="text"
              placeholder={showArchived 
                ? "Suchen in archivierten Reparaturaufträgen..." 
                : "Suchen nach Kommission, Hersteller, Gerätetyp, Seriennummer, Firma, Filiale..."
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 12px',
                border: '1px solid #e1e5e9',
                borderRadius: '6px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
        </div>

        {/* Second Row: Date Filtering */}
        <div style={{ 
          display: 'flex', 
          gap: '1rem', 
          alignItems: 'center', 
          flexWrap: 'wrap',
          marginBottom: '1rem',
          padding: '1rem',
          background: '#f8f9fa',
          borderRadius: '6px',
          border: '1px solid #e9ecef'
        }}>
          {/* Date Field Selector */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '14px', color: '#666', minWidth: '80px' }}>Datum Filter:</span>
            <select
              value={dateFilterField}
              onChange={(e) => setDateFilterField(e.target.value)}
              style={{
                padding: '6px 12px',
                border: '1px solid #e1e5e9',
                borderRadius: '4px',
                fontSize: '14px',
                minWidth: '150px'
              }}
            >
              <option value="werkstattausgang">Werkstattausgang</option>
              <option value="werkstatteingang">Werkstatteingang</option>
              <option value="gesendet_an_werkstatt">Gesendet an Werkstatt</option>
            </select>
          </div>

          {/* Date Range */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '14px', color: '#666' }}>Von:</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{
                padding: '6px 8px',
                border: '1px solid #e1e5e9',
                borderRadius: '4px',
                fontSize: '14px'
              }}
            />
            <span style={{ fontSize: '14px', color: '#666' }}>Bis:</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              style={{
                padding: '6px 8px',
                border: '1px solid #e1e5e9',
                borderRadius: '4px',
                fontSize: '14px'
              }}
            />
          </div>

          {/* Month Button */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setShowMonthPicker(!showMonthPicker)}
              style={{
                padding: '6px 12px',
                background: '#1d426a',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px'
              }}
            >
              Monat
            </button>
            
            {/* Month Picker Modal */}
            {showMonthPicker && (
              <div style={{
                position: 'absolute',
                top: '100%',
                left: 0,
                zIndex: 1000,
                background: 'white',
                border: '1px solid #e1e5e9',
                borderRadius: '6px',
                padding: '1rem',
                boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                minWidth: '200px'
              }}>
                <div style={{ marginBottom: '0.5rem' }}>
                  <label style={{ fontSize: '14px', color: '#666' }}>Jahr:</label>
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                    style={{
                      width: '100%',
                      padding: '4px 8px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      marginTop: '4px'
                    }}
                  >
                    {Array.from({length: 10}, (_, i) => new Date().getFullYear() - 5 + i).map(year => (
                      <option key={year} value={year}>{year}</option>
                    ))}
                  </select>
                </div>
                <div style={{ marginBottom: '0.5rem' }}>
                  <label style={{ fontSize: '14px', color: '#666' }}>Monat:</label>
                  <select
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                    style={{
                      width: '100%',
                      padding: '4px 8px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      marginTop: '4px'
                    }}
                  >
                    {Array.from({length: 12}, (_, i) => i + 1).map(month => (
                      <option key={month} value={month}>
                        {new Date(2024, month - 1, 1).toLocaleDateString('de-DE', { month: 'long' })}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    onClick={() => handleMonthSelection(selectedYear, selectedMonth)}
                    style={{
                      flex: 1,
                      padding: '6px 12px',
                      background: '#1d426a',
                      color: 'white',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '12px'
                    }}
                  >
                    Anwenden
                  </button>
                  <button
                    onClick={() => setShowMonthPicker(false)}
                    style={{
                      flex: 1,
                      padding: '6px 12px',
                      background: '#6c757d',
                      color: 'white',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '12px'
                    }}
                  >
                    Abbrechen
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Company Filter - Searchable */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', position: 'relative' }}>
            <span style={{ fontSize: '14px', color: '#666', minWidth: '60px' }}>Firma:</span>
            <div style={{ position: 'relative', minWidth: '200px' }}>
              <input
                type="text"
                placeholder="Alle Firmen - tippen zum Suchen..."
                value={companySearchTerm}
                onChange={(e) => handleCompanySearchChange(e.target.value)}
                onFocus={() => setShowCompanyDropdown(true)}
                onBlur={() => {
                  // Delay hiding to allow clicks on dropdown items
                  setTimeout(() => setShowCompanyDropdown(false), 150);
                }}
                style={{
                  width: '100%',
                  padding: '6px 12px',
                  border: '1px solid #e1e5e9',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
              
              {/* Dropdown */}
              {showCompanyDropdown && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  zIndex: 1000,
                  background: 'white',
                  border: '1px solid #e1e5e9',
                  borderTop: 'none',
                  borderRadius: '0 0 4px 4px',
                  maxHeight: '200px',
                  overflowY: 'auto',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.15)'
                }}>
                  {/* "Alle Firmen" option */}
                  <div
                    onClick={() => {
                      setSelectedCompany('');
                      setCompanySearchTerm('');
                      setSelectedBranch('');
                      setShowCompanyDropdown(false);
                    }}
                    style={{
                      padding: '8px 12px',
                      cursor: 'pointer',
                      fontSize: '14px',
                      backgroundColor: selectedCompany === '' ? '#f0f0f0' : 'transparent'
                    }}
                    onMouseEnter={(e) => e.target.style.backgroundColor = '#f8f9fa'}
                    onMouseLeave={(e) => e.target.style.backgroundColor = selectedCompany === '' ? '#f0f0f0' : 'transparent'}
                  >
                    Alle Firmen
                  </div>
                  
                  {/* Filtered companies */}
                  {getUniqueCompanies(companySearchTerm).map(company => (
                    <div
                      key={company}
                      onClick={() => handleCompanySelect(company)}
                      style={{
                        padding: '8px 12px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        backgroundColor: selectedCompany === company ? '#f0f0f0' : 'transparent'
                      }}
                      onMouseEnter={(e) => e.target.style.backgroundColor = '#f8f9fa'}
                      onMouseLeave={(e) => e.target.style.backgroundColor = selectedCompany === company ? '#f0f0f0' : 'transparent'}
                    >
                      {company}
                    </div>
                  ))}
                  
                  {/* No results message */}
                  {getUniqueCompanies(companySearchTerm).length === 0 && companySearchTerm && (
                    <div style={{
                      padding: '8px 12px',
                      fontSize: '14px',
                      color: '#999',
                      fontStyle: 'italic'
                    }}>
                      Keine Firmen gefunden
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Filiale Filter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '14px', color: '#666', minWidth: '55px' }}>Filiale:</span>
            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              style={{
                padding: '6px 12px',
                border: '1px solid #e1e5e9',
                borderRadius: '4px',
                fontSize: '14px',
                minWidth: '180px',
                background: 'white'
              }}
            >
              <option value="">Alle Filialen</option>
              {getUniqueBranches().map((branch) => (
                <option key={branch} value={branch}>{branch}</option>
              ))}
            </select>
          </div>

          {/* Clear All Filters Button */}
          <button
            onClick={() => {
              clearDateFilter();
              clearCompanyFilter();
              setShowOnlyUnused(false);
            }}
            style={{
              padding: '6px 12px',
              background: '#dc3545',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '14px'
            }}
          >
            Alle Filter löschen
          </button>
        </div>

        {/* Third Row: Sort */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          {/* Sort */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '14px', color: '#666' }}>Sortieren nach:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{
                padding: '8px 24px 8px 12px',
                border: '1px solid #e1e5e9',
                borderRadius: '4px',
                fontSize: '14px'
              }}
            >
              <option value="created_at">Erstellt am</option>
              <option value="kommission">Kommission</option>
              <option value="hersteller">Hersteller</option>
              <option value="werkstatteingang">Werkstatteingang</option>
              <option value="werkstattausgang">Werkstattausgang</option>
              <option value="nettopreis">Nettopreis</option>
            </select>
            <button
              onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
              style={{
                padding: '8px 12px',
                background: '#1d426a',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px'
              }}
            >
              {sortOrder === 'asc' ? ' ↑ ' : ' ↓ '}
            </button>
          </div>
          
          {/* Invoice Status Filter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '14px', color: '#666', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showOnlyUnused}
                onChange={(e) => setShowOnlyUnused(e.target.checked)}
                style={{
                  width: '16px',
                  height: '16px',
                  cursor: 'pointer',
                  accentColor: '#1d426a'
                }}
              />
              Zeige nur ungenutzte Reparaturaufträge
            </label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <span 
                style={{ 
                  fontSize: '14px', 
                  color: '#666', 
                  cursor: 'help',
                  width: '16px',
                  height: '16px',
                  border: '1px solid #666',
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  lineHeight: '1'
                }}
                title="Hiermit versteckst du Reparaturaufträge welche bereits in einer Rechnung eingepflegt worden sind"
              >
                ?
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Repair Orders Table */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: 8,
        overflow: 'hidden',
        boxShadow: '0 1px 4px #0001'
      }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: '#f8f9fa', borderBottom: '1px solid #e0e0e0' }}>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '50px', fontSize: '14px' }}>
                <input
                  type="checkbox"
                  checked={selectAll}
                  onChange={handleSelectAll}
                  style={{
                    width: '16px',
                    height: '16px',
                    cursor: 'pointer',
                    accentColor: '#1d426a'
                  }}
                />
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '30px', fontSize: '14px' }}></th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '80px', fontSize: '14px' }}>Status</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('werkstattausgang')}>
                Wkst. Ausgang {sortBy === 'werkstattausgang' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('kommission')}>
                Kommission {sortBy === 'kommission' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('customers.company')}>
                Firma {sortBy === 'customers.company' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('customers.branch')}>
                Filiale {sortBy === 'customers.branch' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('nettopreis')}>
                Nettopreis {sortBy === 'nettopreis' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', cursor: 'pointer', fontSize: '14px' }}
                  onClick={() => handleSort('porto')}>
                Porto {sortBy === 'porto' && (sortOrder === 'asc' ? '↑' : '↓')}
              </th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '130px', fontSize: '14px' }}>KV versendet</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '140px', fontSize: '14px' }}>Aktionen</th>
            </tr>
          </thead>
          <tbody>
            {filteredRepairOrders.length === 0 ? (
              <tr>
                <td colSpan="11" style={{ padding: '2rem', textAlign: 'center', color: '#666' }}>
                  {searchTerm ? 'Keine Reparaturaufträge gefunden.' : 'Noch keine Reparaturaufträge erstellt.'}
                </td>
              </tr>
            ) : (
              filteredRepairOrders.map((order) => (
                <React.Fragment key={order.id}>
                  {/* Main Row */}
                  <tr style={{ 
                    borderBottom: '1px solid #f0f0f0',
                    backgroundColor: getOrderInvoiceNumber(order) ? '#f0f8f0' : 'transparent',
                    opacity: order.invoice_status === 'invoiced' && getOrderInvoiceNumber(order) ? 0.6 : 1
                  }}>
                    <td
                      style={{ padding: '12px', textAlign: 'center' }}
                      onClick={() => {
                        if (isOrderAlreadyBilled(order)) {
                          alert(explainBillingBlock(order));
                        }
                      }}
                      title={isOrderAlreadyBilled(order) ? explainBillingBlock(order) : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={selectedOrders.has(order.id)}
                        onChange={() => handleSelectOrder(order)}
                        disabled={isOrderAlreadyBilled(order)}
                        style={{
                          width: '16px',
                          height: '16px',
                          cursor: isOrderAlreadyBilled(order) ? 'not-allowed' : 'pointer',
                          accentColor: '#1d426a',
                          opacity: isOrderAlreadyBilled(order) ? 0.5 : 1
                        }}
                      />
                    </td>
                    <td style={{ padding: '4px', textAlign: 'center' }}>
                      <button
                        onClick={() => toggleRow(order.id)}
                        style={{
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          fontSize: '11px',
                          color: '#666',
                          padding: '2px',
                          borderRadius: '2px',
                          transition: 'all 0.2s',
                          minWidth: '16px',
                          height: '16px'
                        }}
                        onMouseEnter={(e) => e.target.style.background = '#f0f0f0'}
                        onMouseLeave={(e) => e.target.style.background = 'none'}
                      >
                        {expandedRows.has(order.id) ? '▼' : '▶'}
                      </button>
                    </td>
                    <td style={{ padding: '8px', textAlign: 'center' }}>
                      {getOrderInvoiceNumber(order) && (
                        <div style={{ 
                          display: 'flex', 
                          alignItems: 'center', 
                          justifyContent: 'center',
                          flexDirection: 'column',
                          gap: '2px'
                        }}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ 
                            color: order.invoice_status === 'invoiced' ? '#28a745' : '#ffc107'
                          }}>
                            {order.invoice_status === 'invoiced' ? (
                              <path d="M2,21L23,12L2,3V10L17,12L2,14V21Z"/>
                            ) : (
                              <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
                            )}
                          </svg>
                          <div style={{ 
                            fontSize: '11px',
                            fontWeight: '500',
                            color: order.invoice_status === 'invoiced' ? '#28a745' : '#ffc107',
                            whiteSpace: 'nowrap'
                          }}>
                            Re: {getOrderInvoiceNumber(order)}
                          </div>
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px' }}>
                      {order.werkstattausgang ? formatDate(order.werkstattausgang) : '-'}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px', fontWeight: '500' }}>
                      {order.kommission || '-'}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px' }}>
                      {order.customers?.company || '-'}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px' }}>
                      {order.customers?.branch || '-'}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px', fontWeight: '600', color: '#1d426a' }}>
                      {formatPrice(order.nettopreis)}
                    </td>
                    <td style={{ padding: '12px', fontSize: '14px' }}>
                      {formatPrice(order.porto)}
                    </td>

                    <td style={{ padding: '12px', textAlign: 'center' }}>
                      <SentStatusBadge sentAt={order.kv_email_sent_at} />
                    </td>

                    <td style={{ padding: '12px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                        {/* Mail Button */}
                        <button
                          onClick={() => setMailTarget(order)}
                          style={{
                            background: 'none',
                            color: '#1d426a',
                            border: '1px solid #1d426a',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                          title="KV / Auftrag per E-Mail senden"
                        >
                          <MailIcon size={14} />
                        </button>
                        {/* View Button */}
                        <button
                          onClick={() => handleViewOrder(order)}
                          style={{
                            background: 'none',
                            color: '#1d426a',
                            border: '1px solid #1d426a',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.target.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.target.style.transform = 'scale(1)';
                          }}
                          title="KV als PDF anzeigen"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/>
                          </svg>
                        </button>
                        {/* Duplicate Button (Doppelversorgung) */}
                        <button
                          onClick={() => handleDuplicateOrder(order.id)}
                          style={{
                            background: 'none',
                            color: '#1d426a',
                            border: '1px solid #1d426a',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                          title="KV duplizieren (Doppelversorgung)"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M16,1H4C2.9,1 2,1.9 2,3V17H4V3H16V1M19,5H8C6.9,5 6,5.9 6,7V21C6,22.1 6.9,23 8,23H19C20.1,23 21,22.1 21,21V7C21,5.9 20.1,5 19,5M19,21H8V7H19V21Z"/>
                          </svg>
                        </button>
                        {/* Edit Button */}
                        <button
                          onClick={() => !(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) && handleEditOrder(order.id)}
                          disabled={order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number}
                          style={{
                            background: 'none',
                            color: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? '#ccc' : '#1d426a',
                            border: `1px solid ${(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? '#ccc' : '#1d426a'}`,
                            borderRadius: '4px',
                            cursor: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 'not-allowed' : 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease',
                            opacity: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 0.5 : 1
                          }}
                          onMouseEnter={(e) => {
                            if (!(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number)) {
                              e.target.style.transform = 'scale(1.05)';
                            }
                          }}
                          onMouseLeave={(e) => {
                            if (!(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number)) {
                              e.target.style.transform = 'scale(1)';
                            }
                          }}
                          title={(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 'Rechnung bereits erstellt - nicht bearbeitbar' : 'Bearbeiten'}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/>
                          </svg>
                        </button>
                        {/* Delete Button - Only show when not in archive view and not invoiced */}
                        {!showArchived && (
                          <button 
                            onClick={() => !(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) && handleDeleteOrder(order)} 
                            disabled={order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number}
                            title={(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 'Rechnung bereits erstellt - nicht löschbar' : 'Löschen'}
                            style={{
                              background: 'none',
                              color: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? '#ccc' : '#1d426a',
                              border: `1px solid ${(order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? '#ccc' : '#1d426a'}`,
                              borderRadius: '4px',
                              cursor: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 'not-allowed' : 'pointer',
                              padding: '6px 8px',
                              fontSize: '12px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              transition: 'all 0.2s ease',
                              opacity: (order.invoice_status === 'invoiced' && order.invoice_items?.[0]?.invoice?.invoice_number) ? 0.5 : 1
                            }}
                            onMouseEnter={(e) => {
                              if (order.invoice_status !== 'invoiced') {
                                e.target.style.transform = 'scale(1.05)';
                              }
                            }}
                            onMouseLeave={(e) => {
                              if (order.invoice_status !== 'invoiced') {
                                e.target.style.transform = 'scale(1)';
                              }
                            }}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M6,19c0,1.1 0.9,2 2,2h8c1.1,0 2,-0.9 2,-2V7H6V19M8,9h8v10H8V9M15.5,4l-1,-1h-5l-1,1H5V6h14V4H15.5Z"/>
                            </svg>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  
                  {/* Expanded Row */}
                  {expandedRows.has(order.id) && (
                    <tr style={{ background: '#f8f9fa' }}>
                      <td colSpan="10" style={{ padding: '0' }}>
                        <div style={{ padding: '1.5rem', borderTop: '1px solid #e0e0e0' }}>
                          <div style={{ 
                            display: 'grid', 
                            gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', 
                            gap: '1.5rem' 
                          }}>
                            {/* Left Column */}
                            <div>
                              <h4 style={{ margin: '0 0 1rem 0', color: '#1d426a', fontSize: '16px' }}>
                                Gerätedetails
                              </h4>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Hersteller:</span>
                                  <span>{order.hersteller || '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Gerätetyp:</span>
                                  <span>{order.geraetetyp || '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Seriennummer:</span>
                                  <span>{order.seriennummer || '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Zubehör:</span>
                                  <span>{order.zubehoer || '-'}</span>
                                </div>
                              </div>
                            </div>
                            
                            {/* Middle Column */}
                            <div>
                              <h4 style={{ margin: '0 0 1rem 0', color: '#1d426a', fontSize: '16px' }}>
                                Werkstatt Details
                              </h4>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>

                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>KV am:</span>
                                  <span>{order.kv_date ? formatDate(order.kv_date) : '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Per:</span>
                                  <span>{order.per_method || '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Wkst. Eingang:</span>
                                  <span>{order.werkstatteingang ? formatDate(order.werkstatteingang) : '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Gesendet an Werkstatt:</span>
                                  <span>{order.gesendet_an_werkstatt ? formatDate(order.gesendet_an_werkstatt) : '-'}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Werkstattausgang:</span>
                                  <span>{order.werkstattausgang ? formatDate(order.werkstattausgang) : '-'}</span>
                                </div>
                              </div>
                            </div>
                            
                            {/* Right Column */}
                            <div>
                              <h4 style={{ margin: '0 0 1rem 0', color: '#1d426a', fontSize: '16px' }}>
                                Zeitstempel
                              </h4>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Erstellt:</span>
                                  <span>{formatDateTime(order.created_at)}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Aktualisiert:</span>
                                  <span>{formatDateTime(order.updated_at)}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                  <span style={{ fontWeight: '500', color: '#666' }}>Version:</span>
                                  <span>{order.version || 1}</span>
                                </div>
                              </div>
                            </div>
                          </div>
                          
                          {/* Workshop Notes */}
                          {order.werkstatt_notiz && (
                            <div style={{ marginTop: '1.5rem', padding: '1rem', background: 'white', borderRadius: '6px', border: '1px solid #e0e0e0' }}>
                              <h4 style={{ margin: '0 0 0.5rem 0', color: '#1d426a', fontSize: '16px' }}>
                                Werkstatt Notiz
                              </h4>
                              <p style={{ margin: 0, color: '#333', fontSize: '14px' }}>
                                {order.werkstatt_notiz}
                              </p>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Selection Counter & Invoice Button */}
      {selectedOrders.size > 0 && (
        <div style={{
          margin: '1rem 0 0.5rem 0',
          display: 'flex',
          gap: '1rem',
          alignItems: 'center',
          justifyContent: 'center'
        }}>
          <div style={{
            padding: '0.75rem 1rem',
            background: '#e3f2fd',
            borderRadius: '6px',
            fontSize: '14px',
            color: '#1976d2',
            fontWeight: '500',
            border: '1px solid #bbdefb'
          }}>
            {selectedOrders.size} ausgewählt
          </div>
          
          {canAccessInvoices(userRole) && (
          <button
            onClick={handleCreateInvoiceFromSelection}
            style={{
              padding: '0.75rem 1.5rem',
              background: '#28a745',
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              fontSize: '14px',
              fontWeight: '500',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = '#218838';
              e.currentTarget.style.transform = 'scale(1.02)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = '#28a745';
              e.currentTarget.style.transform = 'scale(1)';
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
            </svg>
            Rechnung aus Auswahl erstellen
          </button>
          )}
        </div>
      )}

      {/* Results Info */}
      {totalItems > 0 && (
        <div style={{
          margin: '1rem 0 0.5rem 0',
          padding: '1rem',
          background: '#f8f9fa',
          borderRadius: '6px',
          fontSize: '14px',
          color: '#666',
          textAlign: 'center'
        }}>
          {totalItems} Reparaturaufträge gefunden
          {(searchTerm || selectedCompany || selectedBranch || dateFrom || dateTo) && (
            <span>
              {' (gefiltert nach: '}
              {[
                searchTerm && `Suche: "${searchTerm}"`,
                selectedCompany && `Firma: "${selectedCompany}"`,
                selectedBranch && `Filiale: "${selectedBranch}"`,
                (dateFrom || dateTo) && `Datum: ${dateFrom || '...'} bis ${dateTo || '...'}`
              ].filter(Boolean).join(', ')}
              {')'}
            </span>
          )}
        </div>
      )}

      {/* Items Per Page Selector */}
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        margin: '0.5rem 0',
        fontSize: '14px',
        color: '#666'
      }}>
        <span style={{ marginRight: '8px' }}>
          {itemsPerPage === 999999 ? 'alle' : itemsPerPage} Ergebnisse pro Seite werden angezeigt
        </span>
        <select
          value={itemsPerPage}
          onChange={(e) => handleItemsPerPageChange(parseInt(e.target.value))}
          style={{
            padding: '4px 8px',
            border: '1px solid #ddd',
            borderRadius: '4px',
            fontSize: '14px',
            cursor: 'pointer'
          }}
        >
          <option value={8}>8</option>
          <option value={15}>15</option>
          <option value={30}>30</option>
          <option value={50}>50</option>
          <option value={100}>100</option>
          <option value={999999}>alle</option>
        </select>
      </div>

      {/* Enhanced Pagination */}
      {totalPages > 1 && (
        <div style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          gap: '4px',
          margin: '0.5rem 0 1rem 0',
          padding: '1rem'
        }}>
          {/* First Page Button */}
          <button
            onClick={() => handlePageChange(1)}
            disabled={currentPage === 1}
            style={{
              padding: '8px 10px',
              border: '1px solid #ddd',
              background: currentPage === 1 ? '#f5f5f5' : '#fff',
              color: currentPage === 1 ? '#999' : '#333',
              cursor: currentPage === 1 ? 'not-allowed' : 'pointer',
              borderRadius: '4px',
              fontSize: '14px',
              minWidth: '36px'
            }}
          >
            &lt;&lt;
          </button>

          {/* Previous Button */}
          <button
            onClick={() => handlePageChange(currentPage - 1)}
            disabled={currentPage === 1}
            style={{
              padding: '8px 10px',
              border: '1px solid #ddd',
              background: currentPage === 1 ? '#f5f5f5' : '#fff',
              color: currentPage === 1 ? '#999' : '#333',
              cursor: currentPage === 1 ? 'not-allowed' : 'pointer',
              borderRadius: '4px',
              fontSize: '14px',
              minWidth: '36px'
            }}
          >
            &lt;
          </button>

          {/* Smart Page Numbers */}
          {getPaginationItems().map((item, index) => {
            if (item === '...') {
              return (
                <span
                  key={`ellipsis-${index}`}
                  style={{
                    padding: '8px 4px',
                    color: '#999',
                    fontSize: '14px'
                  }}
                >
                  ...
                </span>
              );
            }

            return (
              <button
                key={item}
                onClick={() => handlePageChange(item)}
                style={{
                  padding: '8px 12px',
                  border: '1px solid #ddd',
                  background: currentPage === item ? '#1d426a' : '#fff',
                  color: currentPage === item ? '#fff' : '#333',
                  cursor: 'pointer',
                  borderRadius: '4px',
                  fontSize: '14px',
                  fontWeight: currentPage === item ? '600' : 'normal',
                  minWidth: '36px'
                }}
              >
                {item}
              </button>
            );
          })}

          {/* Next Button */}
          <button
            onClick={() => handlePageChange(currentPage + 1)}
            disabled={currentPage === totalPages}
            style={{
              padding: '8px 10px',
              border: '1px solid #ddd',
              background: currentPage === totalPages ? '#f5f5f5' : '#fff',
              color: currentPage === totalPages ? '#999' : '#333',
              cursor: currentPage === totalPages ? 'not-allowed' : 'pointer',
              borderRadius: '4px',
              fontSize: '14px',
              minWidth: '36px'
            }}
          >
            &gt;
          </button>

          {/* Last Page Button */}
          <button
            onClick={() => handlePageChange(totalPages)}
            disabled={currentPage === totalPages}
            style={{
              padding: '8px 10px',
              border: '1px solid #ddd',
              background: currentPage === totalPages ? '#f5f5f5' : '#fff',
              color: currentPage === totalPages ? '#999' : '#333',
              cursor: currentPage === totalPages ? 'not-allowed' : 'pointer',
              borderRadius: '4px',
              fontSize: '14px',
              minWidth: '36px'
            }}
          >
            &gt;&gt;
          </button>
        </div>
      )}


      {/* KV PDF-Vorschau */}
      {showViewModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16
          }}
          onClick={closeViewModal}
        >
          <div
            style={{
              background: 'white',
              borderRadius: 12,
              width: 'min(960px, 100%)',
              height: 'min(88vh, 900px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 18px 50px rgba(0,0,0,0.28)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '12px 14px',
              borderBottom: '1px solid #e5e7eb'
            }}>
              <h2 style={{ margin: 0, color: '#1d426a', fontSize: '1.1rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {viewPdfName || `KV ${viewingOrder?.kommission || ''}`.trim() || 'PDF-Vorschau'}
              </h2>
              <button
                type="button"
                onClick={closeViewModal}
                style={{
                  background: '#6c757d',
                  color: 'white',
                  border: 'none',
                  borderRadius: '50%',
                  width: 32,
                  height: 32,
                  cursor: 'pointer',
                  fontSize: 16,
                  flexShrink: 0
                }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, background: '#f8fafc', display: 'flex', flexDirection: 'column' }}>
              {viewPdfLoading && (
                <p style={{ textAlign: 'center', color: '#888', padding: 40 }}>PDF wird erzeugt…</p>
              )}
              {!viewPdfLoading && viewPdfUrl && (
                <PdfGrabPreview url={viewPdfUrl} filename={viewPdfName || 'KV.pdf'} />
              )}
              {!viewPdfLoading && !viewPdfUrl && (
                <p style={{ textAlign: 'center', color: '#888', padding: 40 }}>Keine Vorschau verfügbar.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Success Message Modal */}
      {showSuccessModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: 'white',
            borderRadius: '8px',
            padding: '2rem',
            maxWidth: '400px',
            width: '90%',
            textAlign: 'center',
            boxShadow: '0 4px 20px rgba(0, 0, 0, 0.15)'
          }}>
            <div style={{
              width: '60px',
              height: '60px',
              background: '#28a745',
              borderRadius: '50%',
              margin: '0 auto 1rem auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <svg width="30" height="30" viewBox="0 0 24 24" fill="white">
                <path d="M9,20.42L2.79,14.21L5.62,11.38L9,14.77L18.88,4.88L21.71,7.71L9,20.42Z"/>
              </svg>
            </div>
            <h3 style={{ margin: '0 0 1rem 0', color: '#333', fontSize: '18px' }}>
              Erfolgreich!
            </h3>
            <p style={{ margin: '0 0 2rem 0', fontSize: '16px', color: '#666', lineHeight: '1.5' }}>
              {successMessage}
            </p>
            <button
              onClick={() => setShowSuccessModal(false)}
              style={{
                padding: '12px 24px',
                background: '#1d426a',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: '500',
                transition: 'all 0.2s ease'
              }}
              onMouseEnter={(e) => {
                e.target.style.transform = 'scale(1.05)';
              }}
              onMouseLeave={(e) => {
                e.target.style.transform = 'scale(1)';
              }}
            >
              Verstanden
            </button>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteModal && deletingOrder && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: 'white',
            borderRadius: '8px',
            padding: '2rem',
            maxWidth: '500px',
            width: '90%',
            textAlign: 'center'
          }}>
            <h3 style={{ margin: '0 0 1.5rem 0', color: '#dc3545' }}>
              Reparaturauftrag löschen?
            </h3>
            <p style={{ margin: '0 0 2rem 0', fontSize: '16px', lineHeight: '1.5' }}>
              Sind Sie sicher, dass Sie den Reparaturauftrag von <strong>{deletingOrder.kommission || '-'}-{deletingOrder.customers?.company || '-'}</strong> löschen möchten?
            </p>
            <p style={{ margin: '0 0 2rem 0', fontSize: '14px', color: '#666' }}>
              Der Reparaturauftrag wird archiviert und kann nur noch von Administratoren in der Datenbank gelöscht werden.
            </p>
            <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
              <button
                onClick={() => setShowDeleteModal(false)}
                style={{
                  padding: '10px 20px',
                  background: 'none',
                  color: '#666',
                  border: '1px solid #ccc',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontSize: '14px'
                }}
              >
                Abbrechen
              </button>
              <button
                onClick={confirmDelete}
                style={{
                  padding: '10px 20px',
                  background: '#dc3545',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontSize: '14px'
                }}
              >
                Ja, löschen
              </button>
            </div>
          </div>
        </div>
      )}

      <SendEmailModal
        open={!!mailTarget}
        onClose={() => setMailTarget(null)}
        emailType="kv"
        customer={mailTarget?.customers}
        repairOrder={mailTarget}
        defaultTo={mailTarget?.customers?.email || ''}
        repairOrderId={mailTarget?.id}
        vars={mailTarget ? buildKvEmailVars(mailTarget, mailTarget.customers) : {}}
        onCustomerUpdated={() => {
          setCurrentPage(1);
          loadRepairOrders();
        }}
        onSent={() => {
          setMailTarget(null);
          setCurrentPage(1);
          loadRepairOrders();
        }}
      />
    </div>
  );
};

// Helper function to create warning triangle icon
const WarningTriangle = ({ show, message }) => {
  if (!show) return null;
  
  return (
    <div 
      style={{
        position: 'absolute',
        right: '8px',
        top: '50%',
        transform: 'translateY(-50%)',
        cursor: 'pointer',
        zIndex: 10
      }}
      title={message}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="#dc3545">
        <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/>
      </svg>
    </div>
  );
};

// Helper function to get input style with character limit validation
const getInputStyleWithValidation = (currentValue, maxLength, baseStyle) => {
  const isAtLimit = currentValue && currentValue.length >= maxLength;
  return {
    ...baseStyle,
    border: isAtLimit ? '1px solid #dc3545' : baseStyle.border,
    position: 'relative',
    paddingRight: isAtLimit ? '30px' : baseStyle.paddingRight || '12px'
  };
};

// Invoice List Page Component
const ErstellteRechnungenPage = () => {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
  const [selectedAkustiker, setSelectedAkustiker] = useState('');
  const [mailTarget, setMailTarget] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [sortKey, setSortKey] = useState('invoice_number');
  const [sortDir, setSortDir] = useState('desc'); // höchste Rechnungsnr. zuerst
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingInvoice, setViewingInvoice] = useState(null);
  const [viewPdfUrl, setViewPdfUrl] = useState('');
  const [viewPdfName, setViewPdfName] = useState('');
  const [viewPdfLoading, setViewPdfLoading] = useState(false);

  const closeViewModal = () => {
    if (viewPdfUrl) URL.revokeObjectURL(viewPdfUrl);
    setViewPdfUrl('');
    setViewPdfName('');
    setViewPdfLoading(false);
    setViewingInvoice(null);
    setShowViewModal(false);
  };

  const handleViewInvoice = async (invoice) => {
    if (viewPdfUrl) URL.revokeObjectURL(viewPdfUrl);
    setViewingInvoice(invoice);
    setShowViewModal(true);
    setViewPdfLoading(true);
    setViewPdfUrl('');
    setViewPdfName(`Rechnung ${invoice?.invoice_number || ''}`.trim());
    try {
      const { base64, filename } = await buildInvoicePdfAttachment(invoice);
      const { objectUrl } = pdfBase64ToObjectUrl(base64);
      setViewPdfUrl(objectUrl);
      if (filename) setViewPdfName(filename);
    } catch (e) {
      alert('PDF-Vorschau fehlgeschlagen: ' + (e.message || e));
      closeViewModal();
    } finally {
      setViewPdfLoading(false);
    }
  };

  // Load invoices from database
  const loadInvoices = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('invoices')
        .select(`
          *,
          customers (
            id,
            company,
            branch,
            street,
            location,
            country,
            email,
            invoice_email
          )
        `)
        .eq('archived', showArchived)
        .order('invoice_number', { ascending: false });

      if (error) throw error;
      setInvoices(data || []);
    } catch (error) {
      console.error('Error loading invoices:', error);
      alert('Fehler beim Laden der Rechnungen');
    } finally {
      setLoading(false);
    }
  };

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'invoice_number' || key === 'invoice_date' || key === 'subtotal' || key === 'tax_amount' || key === 'total_amount' || key === 'email_sent_at'
        ? 'desc'
        : 'asc');
    }
  };

  useEffect(() => {
    loadInvoices();
  }, [showArchived]);

  const handleMonthSelection = (year, month) => {
    const endOfMonth = new Date(year, month, 0);
    const startDateString = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDateString = `${year}-${String(month).padStart(2, '0')}-${String(endOfMonth.getDate()).padStart(2, '0')}`;
    setDateFrom(startDateString);
    setDateTo(endDateString);
    setShowMonthPicker(false);
  };

  const clearDateFilter = () => {
    setDateFrom('');
    setDateTo('');
  };

  const akustikerOptions = [...new Set(
    invoices
      .map((invoice) => invoice.customers?.company)
      .filter((company) => company && company.trim())
  )].sort((a, b) => a.localeCompare(b, 'de'));

  const normalizeSearchAmount = (value) =>
    String(value ?? '')
      .replace(/\s/g, '')
      .replace('€', '')
      .replace(/\./g, '')
      .replace(',', '.')
      .trim();

  const filteredInvoices = invoices
    .filter((invoice) => {
      // Akustiker / company filter
      if (selectedAkustiker && invoice.customers?.company !== selectedAkustiker) {
        return false;
      }

      // Date range filter (invoice_date)
      if (dateFrom || dateTo) {
        const invDate = invoice.invoice_date || '';
        if (dateFrom && invDate < dateFrom) return false;
        if (dateTo && invDate > dateTo) return false;
      }

      if (!searchTerm.trim()) return true;

      const term = searchTerm.toLowerCase().trim();
      const amountTerm = normalizeSearchAmount(searchTerm);

      const searchableText = [
        invoice.invoice_number,
        invoice.status,
        invoice.customers?.company,
        invoice.customers?.branch,
        invoice.customers?.street,
        invoice.customers?.location,
        invoice.customers?.country,
        invoice.invoice_date,
        invoice.invoice_date ? new Date(invoice.invoice_date).toLocaleDateString('de-DE') : '',
        invoice.period_start,
        invoice.period_end,
        invoice.email_sent_at ? 'versendet' : 'noch nicht versendet',
        invoice.subtotal != null ? Number(invoice.subtotal).toFixed(2) : '',
        invoice.subtotal != null ? Number(invoice.subtotal).toFixed(2).replace('.', ',') : '',
        invoice.tax_amount != null ? Number(invoice.tax_amount).toFixed(2) : '',
        invoice.tax_amount != null ? Number(invoice.tax_amount).toFixed(2).replace('.', ',') : '',
        invoice.total_amount != null ? Number(invoice.total_amount).toFixed(2) : '',
        invoice.total_amount != null ? Number(invoice.total_amount).toFixed(2).replace('.', ',') : ''
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (searchableText.includes(term)) return true;

      // Amount search (netto / brutto / mwst)
      if (amountTerm && !Number.isNaN(Number(amountTerm))) {
        const needle = Number(amountTerm);
        const amounts = [
          Number(invoice.subtotal),
          Number(invoice.tax_amount),
          Number(invoice.total_amount)
        ].filter((n) => !Number.isNaN(n));

        // Exact or starts-with on formatted amounts
        if (amounts.some((n) => Math.abs(n - needle) < 0.005)) return true;
        if (amounts.some((n) => n.toFixed(2).startsWith(amountTerm) || n.toFixed(2).replace('.', ',').startsWith(searchTerm.trim()))) {
          return true;
        }
      }

      return false;
    })
    .slice()
    .sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1;
      const num = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };
      let cmp = 0;
      switch (sortKey) {
        case 'email_sent_at': {
          const av = a.email_sent_at ? 1 : 0;
          const bv = b.email_sent_at ? 1 : 0;
          cmp = av - bv;
          if (cmp === 0) {
            cmp = String(a.email_sent_at || '').localeCompare(String(b.email_sent_at || ''));
          }
          break;
        }
        case 'invoice_number':
          cmp = num(a.invoice_number) - num(b.invoice_number);
          break;
        case 'customer': {
          const ac = `${a.customers?.company || ''} ${a.customers?.branch || ''}`.trim();
          const bc = `${b.customers?.company || ''} ${b.customers?.branch || ''}`.trim();
          cmp = ac.localeCompare(bc, 'de');
          break;
        }
        case 'invoice_date':
          cmp = String(a.invoice_date || '').localeCompare(String(b.invoice_date || ''));
          break;
        case 'subtotal':
          cmp = num(a.subtotal) - num(b.subtotal);
          break;
        case 'tax_amount':
          cmp = num(a.tax_amount) - num(b.tax_amount);
          break;
        case 'total_amount':
          cmp = num(a.total_amount) - num(b.total_amount);
          break;
        default:
          cmp = 0;
      }
      if (cmp === 0) {
        // stabile Zweit-Sortierung nach Rechnungsnummer
        cmp = num(a.invoice_number) - num(b.invoice_number);
      }
      return cmp * dir;
    });

  const SortTh = ({ colKey, children, align = 'center', width }) => {
    const active = sortKey === colKey;
    const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return (
      <th
        onClick={() => toggleSort(colKey)}
        style={{
          padding: '12px',
          textAlign: align,
          fontWeight: '600',
          color: active ? '#1d426a' : '#333',
          width,
          cursor: 'pointer',
          userSelect: 'none',
          whiteSpace: 'nowrap'
        }}
        title="Klicken zum Sortieren"
      >
        {children}{arrow}
      </th>
    );
  };

  // Invoice action handlers
  const handleDownloadInvoicePDF = async (invoice) => {
    try {
      // Load complete customer data including billing address
      const { data: customerData, error: customerError } = await supabase
        .from('customers')
        .select('*')
        .eq('id', invoice.customer_id)
        .single();

      if (customerError) throw customerError;

      // Load invoice items for this invoice
      const { data: invoiceItems, error: itemsError } = await supabase
        .from('invoice_items')
        .select(`
          *,
          repair_order:repair_orders(
            *,
            customers(*)
          )
        `)
        .eq('invoice_id', invoice.id)
        .order('position');

      if (itemsError) throw itemsError;

      // Prepare invoice data for PDF
      const invoiceData = {
        invoiceNumber: invoice.invoice_number,
        invoiceDate: invoice.invoice_date,
        periodStart: invoice.period_start,
        periodEnd: invoice.period_end,
        customer: customerData,
        taxRate: Number(invoice.tax_rate),
        forceReverseCharge:
          Number(invoice.tax_rate) === 0
          || customerData?.country === 'Österreich'
          || (customerData?.company || '').toLowerCase().includes('optik bauer'),
        manualItems: invoiceItems.filter(item => !item.repair_order_id).map(item => ({
          description: item.description,
          amount: item.line_total ?? item.repair_amount ?? 0,
          line_total: item.line_total ?? item.repair_amount ?? 0,
          type: Number(item.line_total ?? item.repair_amount ?? 0) < 0 ? 'negative' : 'positive'
        }))
      };

      // Prepare selected orders for PDF
      const selectedOrdersForPDF = invoiceItems
        .filter(item => item.repair_order)
        .map(item => ({
          ...item.repair_order,
          nettopreis: item.repair_amount,
          repair_amount: item.repair_amount,
          porto: item.porto,
          werkstattausgang: item.date_performed,
          kommission: item.kommission,
          freigabe: item.repair_order.freigabe,
          kv_repair: item.repair_order.kv_repair,
          bottom: item.repair_order.kulanz
        }));

      // Generate PDF
      const { generateInvoicePDF } = await import('./invoicePdfExport.js');
      generateInvoicePDF(invoiceData, selectedOrdersForPDF);

    } catch (error) {
      console.error('Error generating PDF:', error);
      alert('Fehler beim Generieren der PDF: ' + error.message);
    }
  };

  const handleDownloadInvoiceExcel = async (invoice) => {
    try {
      const { data: customerData, error: customerError } = await supabase
        .from('customers')
        .select('*')
        .eq('id', invoice.customer_id)
        .single();

      if (customerError) throw customerError;

      const { data: invoiceItems, error: itemsError } = await supabase
        .from('invoice_items')
        .select('*')
        .eq('invoice_id', invoice.id)
        .order('position');

      if (itemsError) throw itemsError;

      const repairItems = invoiceItems.filter((item) => item.repair_order_id);
      const manualItems = invoiceItems
        .filter((item) => !item.repair_order_id)
        .map((item) => ({
          description: item.description,
          amount: item.line_total ?? item.repair_amount ?? 0,
          line_total: item.line_total ?? item.repair_amount ?? 0,
          type: Number(item.line_total ?? item.repair_amount ?? 0) < 0 ? 'negative' : 'positive'
        }));

      const rows = buildInvoiceExcelRows({ repairItems, manualItems });
      const totals = calculateInvoicePositionTotals({
        repairItems,
        manualItems,
        customerCountry: customerData?.country
      });

      downloadInvoicePositionsExcel({
        invoiceNumber: invoice.invoice_number,
        rows,
        totals
      });
    } catch (error) {
      console.error('Error generating Excel export:', error);
      alert('Fehler beim Excel-Export: ' + error.message);
    }
  };

  const handleEditInvoice = (invoiceId) => {
    // TODO: Navigate to edit invoice page
    window.location.href = `/rechnung-bearbeiten/${invoiceId}`;
  };

  const handleArchiveInvoice = async (invoice) => {
    if (!window.confirm(`Möchten Sie Rechnung ${invoice.invoice_number} wirklich archivieren?\n\nSie bleibt im Archiv erhalten und kann wiederhergestellt werden.`)) {
      return;
    }
    try {
      const { error } = await supabase
        .from('invoices')
        .update({ archived: true, updated_at: new Date().toISOString() })
        .eq('id', invoice.id);
      if (error) throw error;
      alert('Rechnung erfolgreich archiviert');
      loadInvoices();
    } catch (error) {
      console.error('Error archiving invoice:', error);
      alert('Fehler beim Archivieren der Rechnung: ' + error.message);
    }
  };

  const handleRestoreInvoice = async (invoice) => {
    if (!window.confirm(`Rechnung ${invoice.invoice_number} wiederherstellen?`)) return;
    try {
      const { error } = await supabase
        .from('invoices')
        .update({ archived: false, updated_at: new Date().toISOString() })
        .eq('id', invoice.id);
      if (error) throw error;
      alert('Rechnung wiederhergestellt');
      loadInvoices();
    } catch (error) {
      console.error('Error restoring invoice:', error);
      alert('Fehler beim Wiederherstellen: ' + error.message);
    }
  };

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '80vh',
        flexDirection: 'column',
        gap: '1rem'
      }}>
        <div className="loading-spinner"></div>
        <p style={{ color: '#666', fontSize: '16px' }}>Lade Rechnungen...</p>
      </div>
    );
  }

  return (
    <div style={{ padding: '2rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', marginBottom: '2rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
        <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 60, marginRight: 24 }} />
        <h1 style={{ fontWeight: 400, color: '#1d426a', fontSize: '1.8rem', margin: 0 }}>
          {showArchived ? 'Archivierte Rechnungen' : 'Erstellte Rechnungen'}
        </h1>
      </header>

      <div style={{ marginBottom: '2rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          onClick={() => window.location.href = '/'}
          style={{
            padding: '8px 16px',
            background: '#6c757d',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer',
            fontSize: '14px',
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            e.target.style.background = '#5a6268';
            e.target.style.transform = 'scale(1.02)';
          }}
          onMouseLeave={(e) => {
            e.target.style.background = '#6c757d';
            e.target.style.transform = 'scale(1)';
          }}
        >
          ← Zurück zum Hauptmenü
        </button>
        <button
          type="button"
          onClick={() => setShowArchived(!showArchived)}
          style={{
            padding: '8px 16px',
            background: showArchived ? '#1d426a' : '#6c757d',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          {showArchived ? 'Aktive Rechnungen anzeigen' : 'Archiv anzeigen'}
        </button>
      </div>

      {/* Live search + date filters */}
      {(invoices.length > 0 || searchTerm || dateFrom || dateTo || selectedAkustiker) && (
        <div style={{
          marginBottom: '1.5rem',
          padding: '1rem',
          background: '#f8f9fa',
          borderRadius: 8,
          border: '1px solid #e9ecef',
          display: 'flex',
          flexDirection: 'column',
          gap: '1rem'
        }}>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Suche: Rechnungsnr., Kunde, Datum, Netto, Brutto, MwSt. …"
            style={{
              padding: '12px 16px',
              border: '2px solid #e1e5e9',
              borderRadius: 8,
              fontSize: 16,
              width: '100%',
              boxSizing: 'border-box'
            }}
          />

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <span style={{ fontSize: 14, color: '#666' }}>Akustiker:</span>
            <select
              value={selectedAkustiker}
              onChange={(e) => setSelectedAkustiker(e.target.value)}
              style={{
                padding: '6px 12px',
                border: '1px solid #e1e5e9',
                borderRadius: 4,
                fontSize: 14,
                minWidth: 220,
                maxWidth: 320,
                background: 'white'
              }}
            >
              <option value="">Alle Akustiker</option>
              {akustikerOptions.map((company) => (
                <option key={company} value={company}>{company}</option>
              ))}
            </select>

            <span style={{ fontSize: 14, color: '#666' }}>Zeitraum:</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{ padding: '6px 8px', border: '1px solid #e1e5e9', borderRadius: 4, fontSize: 14 }}
            />
            <span style={{ fontSize: 14, color: '#666' }}>bis</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              style={{ padding: '6px 8px', border: '1px solid #e1e5e9', borderRadius: 4, fontSize: 14 }}
            />

            <div style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={() => setShowMonthPicker(!showMonthPicker)}
                style={{
                  padding: '6px 12px',
                  background: '#1d426a',
                  color: 'white',
                  border: 'none',
                  borderRadius: 4,
                  cursor: 'pointer',
                  fontSize: 14
                }}
              >
                Monat
              </button>
              {showMonthPicker && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  zIndex: 1000,
                  background: 'white',
                  border: '1px solid #e1e5e9',
                  borderRadius: 6,
                  padding: '1rem',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                  minWidth: 220
                }}>
                  <label style={{ fontSize: 14, color: '#666' }}>Jahr:</label>
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(parseInt(e.target.value, 10))}
                    style={{ width: '100%', marginBottom: 8, padding: 6 }}
                  >
                    {[0, 1, 2, 3, 4].map((offset) => {
                      const year = new Date().getFullYear() - offset;
                      return <option key={year} value={year}>{year}</option>;
                    })}
                  </select>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                    {['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'].map((label, idx) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => handleMonthSelection(selectedYear, idx + 1)}
                        style={{
                          padding: '8px 4px',
                          border: '1px solid #ddd',
                          borderRadius: 4,
                          background: 'white',
                          cursor: 'pointer',
                          fontSize: 13
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {(dateFrom || dateTo || searchTerm || selectedAkustiker) && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setSelectedAkustiker('');
                  clearDateFilter();
                }}
                style={{
                  padding: '6px 12px',
                  background: 'none',
                  border: '1px solid #ccc',
                  borderRadius: 4,
                  cursor: 'pointer',
                  fontSize: 14,
                  color: '#666'
                }}
              >
                Filter zurücksetzen
              </button>
            )}

            <span style={{ fontSize: 14, color: '#666', marginLeft: 'auto' }}>
              {filteredInvoices.length} von {invoices.length} Rechnungen
            </span>
          </div>
        </div>
      )}

      {invoices.length === 0 ? (
        <div style={{
          textAlign: 'center',
          padding: '4rem',
          color: '#666'
        }}>
          <h3>{showArchived ? 'Keine archivierten Rechnungen' : 'Noch keine Rechnungen erstellt'}</h3>
          <p>
            {showArchived
              ? 'Archivierte Rechnungen erscheinen hier und können wiederhergestellt werden.'
              : 'Erstellen Sie Ihre erste Rechnung über die Reparaturaufträge.'}
          </p>
        </div>
      ) : filteredInvoices.length === 0 ? (
        <div style={{
          textAlign: 'center',
          padding: '3rem',
          color: '#666',
          background: '#f8f9fa',
          borderRadius: 8,
          border: '1px solid #e0e0e0'
        }}>
          <h3 style={{ marginTop: 0 }}>Keine Treffer</h3>
          <p>Keine Rechnung entspricht der Suche / dem Zeitraum.</p>
        </div>
      ) : (
        <div style={{ 
          background: 'white', 
          border: '1px solid #e0e0e0', 
          borderRadius: 8, 
          overflow: 'hidden',
          boxShadow: '0 1px 4px #0001'
        }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: '#f8f9fa', borderBottom: '1px solid #e0e0e0' }}>
                <SortTh colKey="email_sent_at" width="140px">Status</SortTh>
                <SortTh colKey="invoice_number" width="120px">Rechnung Nr.</SortTh>
                <SortTh colKey="customer" align="left">Kunde</SortTh>
                <SortTh colKey="invoice_date" width="120px">Datum</SortTh>
                <SortTh colKey="subtotal" align="right" width="100px">Netto</SortTh>
                <SortTh colKey="tax_amount" align="right" width="80px">MwSt.</SortTh>
                <SortTh colKey="total_amount" align="right" width="100px">Gesamt</SortTh>
                <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333', width: '180px' }}>Aktionen</th>
              </tr>
            </thead>
            <tbody>
              {filteredInvoices.map((invoice, index) => (
                <tr key={invoice.id} style={{ 
                  borderBottom: index < filteredInvoices.length - 1 ? '1px solid #f0f0f0' : 'none',
                  backgroundColor: 'transparent'
                }}>
                  <td style={{ padding: '12px', textAlign: 'center' }}>
                    <SentStatusBadge sentAt={invoice.email_sent_at} />
                  </td>
                  <td style={{ padding: '12px', textAlign: 'center', fontWeight: '500' }}>
                    {invoice.invoice_number}
                  </td>
                  <td style={{ padding: '12px' }}>
                    <div style={{ fontWeight: '500' }}>{invoice.customers?.company}</div>
                    <div style={{ fontSize: '12px', color: '#666' }}>{invoice.customers?.branch}</div>
                  </td>
                  <td style={{ padding: '12px', textAlign: 'center', fontSize: '14px' }}>
                    {new Date(invoice.invoice_date).toLocaleDateString('de-DE')}
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right', fontSize: '14px', fontWeight: '500' }}>
                    {invoice.subtotal.toFixed(2)}€
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right', fontSize: '14px' }}>
                    {invoice.tax_amount.toFixed(2)}€
                  </td>
                  <td style={{ padding: '12px', textAlign: 'right', fontSize: '14px', fontWeight: '600', color: '#1d426a' }}>
                    {invoice.total_amount.toFixed(2)}€
                  </td>
                  <td style={{ padding: '12px' }}>
                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}>
                      <button
                        onClick={() => setMailTarget(invoice)}
                        style={{
                          background: 'none',
                          color: '#1d426a',
                          border: '1px solid #1d426a',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          padding: '6px 8px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          transition: 'all 0.2s ease'
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.transform = 'scale(1.05)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.transform = 'scale(1)';
                        }}
                        title="Rechnung per E-Mail senden"
                      >
                        <MailIcon size={14} />
                      </button>

                      {/* View / Auge */}
                      <button
                        onClick={() => handleViewInvoice(invoice)}
                        style={{
                          background: 'none',
                          color: '#1d426a',
                          border: '1px solid #1d426a',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          padding: '6px 8px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          transition: 'all 0.2s ease'
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.transform = 'scale(1.05)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.transform = 'scale(1)';
                        }}
                        title="Rechnung als PDF anzeigen"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/>
                        </svg>
                      </button>

                      {/* PDF Button */}
                      <button
                        onClick={() => handleDownloadInvoicePDF(invoice)}
                        style={{
                          background: 'none',
                          color: '#1d426a',
                          border: '1px solid #1d426a',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          padding: '6px 8px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          transition: 'all 0.2s ease'
                        }}
                        onMouseEnter={(e) => {
                          e.target.style.transform = 'scale(1.05)';
                        }}
                        onMouseLeave={(e) => {
                          e.target.style.transform = 'scale(1)';
                        }}
                        title="PDF herunterladen"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
                        </svg>
                      </button>
                      
                      {/* Edit Button */}
                      <button
                        onClick={() => handleEditInvoice(invoice.id)}
                        style={{
                          background: 'none',
                          color: '#1d426a',
                          border: '1px solid #1d426a',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          padding: '6px 8px',
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          transition: 'all 0.2s ease'
                        }}
                        onMouseEnter={(e) => {
                          e.target.style.transform = 'scale(1.05)';
                        }}
                        onMouseLeave={(e) => {
                          e.target.style.transform = 'scale(1)';
                        }}
                        title="Bearbeiten"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/>
                        </svg>
                      </button>
                      
                      {/* Archive / Restore */}
                      {showArchived ? (
                        <button
                          onClick={() => handleRestoreInvoice(invoice)}
                          style={{
                            background: 'none',
                            color: '#15803d',
                            border: '1px solid #15803d',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                          title="Wiederherstellen"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12.5,8C9.85,8 7.45,9 5.6,10.6L2,7V16H11L7.38,12.38C8.77,11.22 10.54,10.5 12.5,10.5C16.04,10.5 19.05,12.81 20.1,16L22.47,15.22C21.08,11.03 17.15,8 12.5,8Z"/>
                          </svg>
                        </button>
                      ) : (
                        <button
                          onClick={() => handleArchiveInvoice(invoice)}
                          style={{
                            background: 'none',
                            color: '#1d426a',
                            border: '1px solid #1d426a',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            padding: '6px 8px',
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.2s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.05)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                          title="Archivieren"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M3,3H21V7H3V3M4,8H20V21H4V8M9.5,11A0.5,0.5 0 0,0 9,11.5V13H15V11.5A0.5,0.5 0 0,0 14.5,11H9.5Z"/>
                          </svg>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Rechnungs-PDF-Vorschau (wie KV: Grab/Zoom, mehrseitig) */}
      {showViewModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16
          }}
          onClick={closeViewModal}
        >
          <div
            style={{
              background: 'white',
              borderRadius: 12,
              width: 'min(960px, 100%)',
              height: 'min(88vh, 900px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 18px 50px rgba(0,0,0,0.28)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '12px 14px',
              borderBottom: '1px solid #e5e7eb'
            }}>
              <h2 style={{ margin: 0, color: '#1d426a', fontSize: '1.1rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {viewPdfName || `Rechnung ${viewingInvoice?.invoice_number || ''}`.trim() || 'PDF-Vorschau'}
              </h2>
              <button
                type="button"
                onClick={closeViewModal}
                style={{
                  background: '#6c757d',
                  color: 'white',
                  border: 'none',
                  borderRadius: '50%',
                  width: 32,
                  height: 32,
                  cursor: 'pointer',
                  fontSize: 16,
                  flexShrink: 0
                }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, background: '#f8fafc', display: 'flex', flexDirection: 'column' }}>
              {viewPdfLoading && (
                <p style={{ textAlign: 'center', color: '#888', padding: 40 }}>PDF wird erzeugt…</p>
              )}
              {!viewPdfLoading && viewPdfUrl && (
                <PdfGrabPreview url={viewPdfUrl} filename={viewPdfName || 'Rechnung.pdf'} />
              )}
              {!viewPdfLoading && !viewPdfUrl && (
                <p style={{ textAlign: 'center', color: '#888', padding: 40 }}>Keine Vorschau verfügbar.</p>
              )}
            </div>
          </div>
        </div>
      )}

      <SendEmailModal
        open={!!mailTarget}
        onClose={() => setMailTarget(null)}
        emailType="invoice"
        customer={mailTarget?.customers}
        invoice={mailTarget}
        defaultTo={mailTarget?.customers?.invoice_email || ''}
        invoiceId={mailTarget?.id}
        vars={mailTarget ? buildInvoiceEmailVars(mailTarget, mailTarget.customers) : {}}
        onCustomerUpdated={() => loadInvoices()}
        onSent={() => {
          setMailTarget(null);
          loadInvoices();
        }}
      />
    </div>
  );
};

// Invoice Creation Page Component
const RechnungErstellenPage = () => {
  const navigate = useNavigate();
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [selectedOrders, setSelectedOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // Invoice form state
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().split('T')[0]);
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [isEditingNumber, setIsEditingNumber] = useState(false);
  const [numberValidation, setNumberValidation] = useState({
    level: 'ok',
    isValid: true,
    message: '',
    expectedNext: null
  });
  const [suggestedInvoiceNumber, setSuggestedInvoiceNumber] = useState('');

  // Manual line items state
  const [manualItems, setManualItems] = useState([]);
  const [showManualItemModal, setShowManualItemModal] = useState(false);
  const [manualItemType, setManualItemType] = useState('positive'); // 'positive' or 'negative'
  const [manualItemForm, setManualItemForm] = useState({
    description: '',
    amount: ''
  });

  // Sorting state
  const [sortBy, setSortBy] = useState('datum'); // 'datum' or 'filiale'
  const [sortOrder, setSortOrder] = useState('asc'); // 'asc' or 'desc'
  
  // Auto-save state
  const [autoSaveTimeout, setAutoSaveTimeout] = useState(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [draftInvoiceId, setDraftInvoiceId] = useState(null);
  const draftInvoiceIdRef = useRef(null);

  // Get next invoice number (höchste vergebene Nummer + 1)
  const getNextInvoiceNumber = async () => {
    try {
      return await getExpectedNextInvoiceNumber(supabase, {
        excludeInvoiceId: draftInvoiceIdRef.current
      });
    } catch (error) {
      console.error('Error getting next invoice number:', error);
      return '8125';
    }
  };

  const validateInvoiceNumber = async (number, excludeInvoiceId = null) => {
    const result = await evaluateInvoiceNumber(supabase, number, {
      excludeInvoiceId,
      originalNumber: suggestedInvoiceNumber || null
    });
    setNumberValidation(result);
    return result;
  };

  useEffect(() => {
    // Get order IDs from URL parameters
    const urlParams = new URLSearchParams(window.location.search);
    const orderIds = urlParams.get('orders');
    
    // Get period parameters from URL
    const periodStart = urlParams.get('periodStart');
    const periodEnd = urlParams.get('periodEnd');
    
    if (orderIds) {
      const ids = orderIds.split(',').map(id => id.trim());
      setSelectedOrderIds(ids);
      loadSelectedOrders(ids);
      // Load next invoice number
      loadNextInvoiceNumber();
      
      // Set period fields if provided
      if (periodStart) {
        setPeriodStart(periodStart);
      }
      if (periodEnd) {
        setPeriodEnd(periodEnd);
      }
    } else {
      // No orders selected, redirect back
      window.location.href = '/erstellte-reperaturauftrage';
    }
  }, []);

  const loadNextInvoiceNumber = async () => {
    const nextNumber = await getNextInvoiceNumber();
    setSuggestedInvoiceNumber(nextNumber);
    setInvoiceNumber(nextNumber);
    setNumberValidation({
      level: 'ok',
      isValid: true,
      message: '',
      expectedNext: nextNumber
    });
  };

  const clearInvoiceAutoSaveTimer = () => {
    if (autoSaveTimeout) {
      clearTimeout(autoSaveTimeout);
      setAutoSaveTimeout(null);
    }
  };

  const buildInvoiceItemRows = (invoiceId) => {
    const rows = [];

    selectedOrders.forEach((order, index) => {
      const repairCost = calculateRepairCost(order);
      const portoCost = calculatePorto(order);

      rows.push({
        invoice_id: invoiceId,
        repair_order_id: order.id,
        position: index + 1,
        date_performed: order.werkstattausgang || order.created_at,
        kommission: order.kommission || '',
        description: getRepairDescription(order),
        filiale: order.customers?.branch || '',
        repair_amount: repairCost,
        porto: portoCost,
        line_total: repairCost + portoCost,
        created_at: new Date().toISOString()
      });
    });

    manualItems.forEach((item, index) => {
      const lineTotal = getManualItemLineTotal(item);
      rows.push({
        invoice_id: invoiceId,
        repair_order_id: null,
        position: selectedOrders.length + index + 1,
        date_performed: new Date().toISOString().split('T')[0],
        kommission: getManualItemKommission(item) || null,
        description: item.description,
        filiale: '',
        repair_amount: lineTotal,
        porto: 0,
        line_total: lineTotal,
        created_at: new Date().toISOString()
      });
    });

    return rows;
  };

  const assertBillingCountryForInvoice = () => {
    const customers = selectedOrders.map((o) => o.customers).filter(Boolean);
    const missing = customers.filter((c) => !c.billing_country);
    if (missing.length === 0) return true;
    const names = [...new Set(missing.map((c) => c.company || c.branch || 'Unbekannt'))].join(', ');
    alert(
      'Rechnungsland fehlt.\n\n' +
        `Beim Akustiker fehlt die Rechnungsadresse → Land:\n${names}\n\n` +
        'Bitte unter Akustiker das Rechnungsland setzen (Deutschland oder Österreich). Ohne Angabe wird keine Rechnung gespeichert.'
    );
    return false;
  };

  // Insert once, then update — prevents duplicate invoice_number on auto-save + manual save
  const persistInvoice = async ({ status = 'draft', sentAt = null } = {}) => {
    if (!assertBillingCountryForInvoice()) {
      throw new Error('Rechnungsland fehlt');
    }

    const { subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();

    const invoicePayload = {
      invoice_number: invoiceNumber.trim(),
      invoice_date: invoiceDate,
      customer_id: selectedOrders[0].customers.id,
      period_start: periodStart || null,
      period_end: periodEnd || null,
      status,
      subtotal,
      tax_amount: totalTax,
      tax_rate: taxRate,
      total_amount: grandTotal,
      updated_at: new Date().toISOString()
    };

    if (sentAt) {
      invoicePayload.sent_at = sentAt;
    }

    let invoiceId = draftInvoiceIdRef.current;

    if (invoiceId) {
      const { error: updateError } = await supabase
        .from('invoices')
        .update(invoicePayload)
        .eq('id', invoiceId);

      if (updateError) throw updateError;
    } else {
      const { data: invoice, error: insertError } = await supabase
        .from('invoices')
        .insert([{ ...invoicePayload, created_at: new Date().toISOString() }])
        .select()
        .single();

      if (insertError) throw insertError;
      invoiceId = invoice.id;
      draftInvoiceIdRef.current = invoiceId;
      setDraftInvoiceId(invoiceId);
    }

    const { error: deleteError } = await supabase
      .from('invoice_items')
      .delete()
      .eq('invoice_id', invoiceId);

    if (deleteError) throw deleteError;

    const itemRows = buildInvoiceItemRows(invoiceId);
    if (itemRows.length > 0) {
      const { error: itemsError } = await supabase.from('invoice_items').insert(itemRows);
      if (itemsError) throw itemsError;
    }

    const repairOrderStatus = status === 'sent' ? 'invoiced' : 'draft';
    const { error: statusError } = await supabase
      .from('repair_orders')
      .update({ invoice_status: repairOrderStatus })
      .in('id', selectedOrders.map(order => order.id));

    if (statusError) throw statusError;

    return invoiceId;
  };

  // Auto-save function (without redirect)
  const handleAutoSave = async () => {
    if (isAutoSaving || selectedOrders.length === 0) return;
    if (!invoiceNumber.trim() || !invoiceDate) return;
    // Kein Auto-Save ohne Rechnungsland (Alert erst beim manuellen Speichern)
    if (selectedOrders.some((o) => !o.customers?.billing_country)) return;
    // Bei ungültiger / abweichender Nr. nicht still speichern
    const nrCheck = await validateInvoiceNumber(invoiceNumber, draftInvoiceIdRef.current);
    if (!nrCheck.isValid || nrCheck.level === 'warn') return;

    try {
      setIsAutoSaving(true);
      await persistInvoice({ status: 'draft' });
      setHasUnsavedChanges(false);
      console.log('Auto-save completed successfully');
    } catch (error) {
      console.error('Error during auto-save:', error);
      alert('Auto-Speichern fehlgeschlagen: ' + error.message);
    } finally {
      setIsAutoSaving(false);
    }
  };

  // Set up auto-save timer
  useEffect(() => {
    if (hasUnsavedChanges && selectedOrders.length > 0) {
      // Clear existing timeout
      if (autoSaveTimeout) {
        clearTimeout(autoSaveTimeout);
      }
      
      // Set new timeout for 30 seconds
      const timeout = setTimeout(() => {
        handleAutoSave();
      }, 30000);
      
      setAutoSaveTimeout(timeout);
      
      return () => clearTimeout(timeout);
    }
  }, [hasUnsavedChanges, selectedOrders]);

  // Track form changes
  useEffect(() => {
    setHasUnsavedChanges(true);
  }, [
    invoiceNumber, invoiceDate, periodStart, periodEnd, selectedOrders, manualItems
  ]);

  // Browser warning for unsaved changes
  useUnsavedChangesWarning(hasUnsavedChanges);

  const loadSelectedOrders = async (orderIds) => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('repair_orders')
        .select(`
          *,
          customers (
            id,
            company,
            branch,
            street,
            location,
            country,
            contact_person,
            billing_street,
            billing_location,
            billing_country,
            ust_id
          )
        `)
        .in('id', orderIds);

      if (error) throw error;
      setSelectedOrders(data || []);
    } catch (error) {
      console.error('Error loading selected orders:', error);
      alert('Fehler beim Laden der ausgewählten Reparaturaufträge');
    } finally {
      setLoading(false);
    }
  };

  // Helper function to calculate repair costs
  const calculateRepairCost = (order) => {
    // If nettopreis is already calculated and stored, use it
    if (order.nettopreis && order.nettopreis > 0) {
      return parseFloat(order.nettopreis);
    }
    
    // Otherwise, calculate from individual components (for new orders)
    let total = 0;
    
    // Add arbeitszeit cost
    if (order.arbeitszeit) {
      if (order.austria_arbeitszeit && order.customers?.country === 'Österreich') {
        total += parseFloat(order.austria_arbeitszeit) || 0;
      } else {
        // Default arbeitszeit costs
        if (order.customers?.country === 'Österreich') {
          total += 26.00; // Default for Austria
        } else {
          total += 22.00; // Default for Germany
        }
      }
    }
    
    // Add other arbeiten costs
    const ARBEITEN_COSTS = {
      'fehlerdiagnose': 5.95,
      'reinigung': 5.95,
      'kleinmaterial': 5.95,
      'endkontrolle': 5.95,
      'hoerer_repariert': 14.90,
      'schale_repariert': 14.90,
      'zugfaden': 5.95,
      'cerumenschutz': 5.95,
      'faceplate': 14.90,
      'ido_schale': 32.00,
      'hdo_schale': 32.00,
      'winkel': 5.95,
      'batteriekontakt': 5.95,
      'lautstaerke': 5.95,
      'programmiertaste': 5.95,
      'mikrofon': 14.90,
      'hoerer': 14.90,
      'kabel': 14.90,
      'daempfung': 5.95,
      'schwierige_faelle': 32.00
    };
    
    // Add costs for selected arbeiten
    Object.keys(ARBEITEN_COSTS).forEach(key => {
      if (order[key]) {
        total += ARBEITEN_COSTS[key];
      }
    });
    
    // Add manual arbeiten costs
    Object.keys(order).forEach(key => {
      if (key.endsWith('_manual') && order[key]) {
        const manualCost = parseFloat(order[key]) || 0;
        total += manualCost;
      }
    });
    
    return total;
  };

  // Helper function to calculate porto
  const calculatePorto = (order) => {
    // If porto is already calculated and stored, use it
    if (order.porto !== undefined && order.porto !== null) {
      return parseFloat(order.porto);
    }
    
    // If no stored porto value, return 0 (no porto)
    return 0;
  };

  // Helper function to get repair description
  const getRepairDescription = (order) => {
    // Check for KV repair or kostenpflichtige Reparatur - always "einzelne Positionen"
    if (order.freigabe === 'Reparatur laut KV durchführen' || order.freigabe === 'Kostenpflichtige Reparatur') {
      return 'einzelne Positionen';
    }
    
    // Check for specific status - just the word, no date or extra text
    if (order.freigabe === 'Garantie') {
      return 'Garantie';
    }
    if (order.freigabe === 'Reklamation') {
      return 'Reklamation';
    }
    if (order.freigabe === 'Unrepariert zurückschicken') {
      return 'Unrepariert zurück';
    }
    if (order.freigabe === 'Verschrotten') {
      return 'Verschrotten';
    }
    
    // Check for Kulanz - just "Kulanz"
    if (order.kulanz) {
      return 'Kulanz';
    }
    
    // If freigabe has other specific values, use them
    if (order.freigabe && order.freigabe !== 'Keine angabe') {
      return order.freigabe;
    }
    
    // Build description from selected arbeiten
    const selectedArbeiten = [];
    const ARBEITEN_NAMES = {
      'fehlerdiagnose': 'Fehlerdiagnose',
      'reinigung': 'Reinigung',
      'kleinmaterial': 'Kleinmaterial',
      'arbeitszeit': 'Arbeitszeit',
      'endkontrolle': 'Endkontrolle',
      'hoerer_repariert': 'Hörer repariert',
      'schale_repariert': 'Schale repariert',
      'zugfaden': 'Zugfaden',
      'cerumenschutz': 'Cerumenschutz',
      'faceplate': 'Gehäuse / Faceplate',
      'ido_schale': 'Gehäuse / IDO Schale',
      'hdo_schale': 'Gehäuse / HDO Schale',
      'winkel': 'Winkel',
      'batteriekontakt': 'Batteriekontakt',
      'lautstaerke': 'Lautstärke',
      'programmiertaste': 'Programmiertaste',
      'mikrofon': 'Mikrofon',
      'hoerer': 'Hörer',
      'kabel': 'Kabel',
      'daempfung': 'Dämpfung',
      'schwierige_faelle': 'Schwierige Fälle'
    };
    
    Object.keys(ARBEITEN_NAMES).forEach(key => {
      if (order[key]) {
        selectedArbeiten.push(ARBEITEN_NAMES[key]);
      }
    });
    
    return selectedArbeiten.length > 0 ? selectedArbeiten.join(', ') : 'Einzelne Positionen';
  };

  const calculateInvoiceTotals = () => {
    const totalRepairCost = selectedOrders.reduce((sum, order) => sum + calculateRepairCost(order), 0);
    const totalPorto = selectedOrders.reduce((sum, order) => sum + calculatePorto(order), 0);
    const totalManualAmount = manualItems.reduce((sum, item) => sum + getManualItemLineTotal(item), 0);
    const subtotal = totalRepairCost + totalPorto + totalManualAmount;
    const taxRate = selectedOrders[0]?.customers?.country === 'Österreich' ? 0 : 0.19;
    const totalTax = subtotal * taxRate;
    const grandTotal = subtotal + totalTax;
    return { totalRepairCost, totalPorto, totalManualAmount, subtotal, taxRate, totalTax, grandTotal };
  };

  const formatGermanDecimal = (value) => Number(value).toFixed(2).replace('.', ',');

  // Manual item handlers
  const handleAddManualItem = (type) => {
    setManualItemType(type);
    setManualItemForm({ description: '', amount: '' });
    setShowManualItemModal(true);
  };

  const handleSaveManualItem = () => {
    if (!manualItemForm.description.trim() || !manualItemForm.amount.trim()) {
      alert('Bitte füllen Sie alle Felder aus.');
      return;
    }

    const amount = parseFloat(manualItemForm.amount.replace(',', '.'));
    if (isNaN(amount) || amount <= 0) {
      alert('Bitte geben Sie einen gültigen Betrag ein.');
      return;
    }

    const newItem = {
      id: Date.now(),
      description: manualItemForm.description.trim(),
      amount: Math.abs(amount),
      type: manualItemType
    };

    setManualItems(prev => [...prev, newItem]);
    setShowManualItemModal(false);
    setManualItemForm({ description: '', amount: '' });
  };

  const handleRemoveManualItem = (itemId) => {
    setManualItems(prev => prev.filter(item => item.id !== itemId));
  };

  // PDF export for invoice creation
  const handleInvoicePDFExport = async () => {
    try {
      if (!invoiceNumber.trim() || !invoiceDate) {
        alert('Bitte füllen Sie alle Pflichtfelder aus.');
        return;
      }

      if (!numberValidation.isValid) {
        alert('Bitte korrigieren Sie die Rechnungsnummer.');
        return;
      }

      // Calculate totals
      const { subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();

      // Create invoice data for PDF
      const invoiceData = {
        invoiceNumber: invoiceNumber,
        invoiceDate: invoiceDate,
        periodStart: periodStart,
        periodEnd: periodEnd,
        customer: selectedOrders[0]?.customers || {},
        manualItems: manualItems
      };

      // Prepare selected orders for PDF
      const selectedOrdersForPDF = selectedOrders.map(order => ({
        ...order,
        nettopreis: calculateRepairCost(order),
        repair_amount: calculateRepairCost(order),
        porto: calculatePorto(order),
        werkstattausgang: order.werkstattausgang,
        kommission: order.kommission,
        freigabe: order.freigabe,
        kv_repair: order.kv_repair,
        bottom: order.kulanz
      }));

      // Generate PDF
      const { generateInvoicePDF } = await import('./invoicePdfExport.js');
      generateInvoicePDF(invoiceData, selectedOrdersForPDF);

    } catch (error) {
      console.error('Error generating PDF:', error);
      alert('Fehler beim Generieren der PDF: ' + error.message);
    }
  };

  const handleInvoiceExcelExport = () => {
    if (selectedOrders.length === 0) {
      alert('Keine Positionen zum Exportieren.');
      return;
    }

    const { subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();
    const rows = [];

    selectedOrders.forEach((order) => {
      const repairCost = calculateRepairCost(order);
      const portoCost = calculatePorto(order);
      const lineNet = repairCost + portoCost;
      rows.push([
        order.werkstattausgang ? new Date(order.werkstattausgang).toLocaleDateString('de-DE') : '',
        order.kommission || '',
        getRepairDescription(order),
        order.customers?.branch || '',
        formatGermanDecimal(repairCost),
        formatGermanDecimal(portoCost),
        formatGermanDecimal(lineNet)
      ]);
    });

    manualItems.forEach((item) => {
      const lineNet = getManualItemLineTotal(item);
      rows.push([
        '',
        getManualItemKommission(item),
        item.description || '',
        '',
        formatGermanDecimal(lineNet),
        formatGermanDecimal(0),
        formatGermanDecimal(lineNet)
      ]);
    });

    rows.push(['', '', '', '', '', 'Netto', formatGermanDecimal(subtotal)]);
    rows.push(['', '', '', '', '', `MwSt ${(taxRate * 100).toFixed(0)}%`, formatGermanDecimal(totalTax)]);
    rows.push(['', '', '', '', '', 'Endbetrag', formatGermanDecimal(grandTotal)]);

    const csvContent = '\uFEFF' + [
      'Datum;Kommission;Reparatur;Filiale;Rep.kosten;Porto;Gesamt',
      ...rows.map((row) => row.join(';'))
    ].join('\r\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Rechnung_${invoiceNumber || 'Entwurf'}_Positionen.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const confirmInvoiceNumberBeforeSave = async () => {
    const result = await validateInvoiceNumber(invoiceNumber, draftInvoiceIdRef.current);
    if (!result.isValid) {
      alert(result.message || 'Bitte korrigieren Sie die Rechnungsnummer.');
      return false;
    }
    if (result.level === 'warn') {
      return window.confirm(
        `${result.message}\n\nMöchten Sie die Rechnung trotzdem mit der Nummer ${invoiceNumber.trim()} speichern?`
      );
    }
    return true;
  };

  // Invoice saving handlers
  const handleSaveInvoice = async () => {
    try {
      if (!invoiceNumber.trim() || !invoiceDate) {
        alert('Bitte füllen Sie alle Pflichtfelder aus.');
        return;
      }
      if (!assertBillingCountryForInvoice()) return;
      if (!(await confirmInvoiceNumberBeforeSave())) return;

      clearInvoiceAutoSaveTimer();
      await persistInvoice({ status: 'draft' });

      alert('Rechnung erfolgreich gespeichert!');
      setHasUnsavedChanges(false);

      setTimeout(() => {
        navigate('/erstellte-rechnungen');
      }, 1000);
    } catch (error) {
      console.error('Error saving invoice:', error);
      alert('Fehler beim Speichern der Rechnung: ' + error.message);
    }
  };

  const handleSaveAndSend = async () => {
    try {
      if (!invoiceNumber.trim() || !invoiceDate) {
        alert('Bitte füllen Sie alle Pflichtfelder aus.');
        return;
      }
      if (!assertBillingCountryForInvoice()) return;
      if (!(await confirmInvoiceNumberBeforeSave())) return;

      clearInvoiceAutoSaveTimer();
      await persistInvoice({
        status: 'sent',
        sentAt: new Date().toISOString()
      });

      alert('Rechnung erfolgreich erstellt und gesendet!');
      setHasUnsavedChanges(false);
      window.location.href = '/erstellte-rechnungen';
    } catch (error) {
      console.error('Error saving and sending invoice:', error);
      alert('Fehler beim Speichern und Senden der Rechnung: ' + error.message);
    }
  };

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '80vh',
        flexDirection: 'column',
        gap: '1rem'
      }}>
        <div className="loading-spinner"></div>
        <p style={{ color: '#666', fontSize: '16px' }}>Lade ausgewählte Reparaturaufträge...</p>
      </div>
    );
  }

  return (
    <div style={{ padding: '2rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', marginBottom: '2rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 60, marginRight: 24 }} />
          <h1 style={{ fontWeight: 400, color: '#1d426a', fontSize: '1.8rem', margin: 0 }}>Rechnung erstellen</h1>
        </div>
      </header>

      <div style={{ marginBottom: '2rem' }}>
        <button
          onClick={() => window.location.href = '/erstellte-reperaturauftrage'}
          style={{
            padding: '8px 16px',
            background: '#6c757d',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer',
            fontSize: '14px',
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            e.target.style.background = '#5a6268';
            e.target.style.transform = 'scale(1.02)';
          }}
          onMouseLeave={(e) => {
            e.target.style.background = '#6c757d';
            e.target.style.transform = 'scale(1)';
          }}
        >
          ← Zurück zu Reparaturaufträge
        </button>
      </div>

      {/* Invoice Form Section */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: '8px',
        padding: '2rem',
        marginBottom: '2rem'
      }}>
        <h2 style={{ color: '#1d426a', marginBottom: '1.5rem' }}>Rechnungsinformationen</h2>
        
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '1.5rem', alignItems: 'end' }}>
          {/* Invoice Number */}
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Rechnungsnummer *
            </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              {isEditingNumber ? (
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => {
                    setInvoiceNumber(e.target.value);
                    if (e.target.value.trim()) {
                      validateInvoiceNumber(e.target.value, draftInvoiceIdRef.current);
                    }
                  }}
                  onBlur={() => setIsEditingNumber(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setIsEditingNumber(false);
                    }
                  }}
                  autoFocus
                  style={{
                    padding: '6px 10px',
                    border: `2px solid ${invoiceNumberBorderColor(numberValidation)}`,
                    borderRadius: '4px',
                    fontSize: '14px',
                    flex: 1,
                    color: numberValidation.level === 'error' ? '#b91c1c' : (numberValidation.level === 'warn' ? '#b45309' : undefined)
                  }}
                />
              ) : (
                <div style={{
                  padding: '6px 10px',
                  border: `2px solid ${invoiceNumberBorderColor(numberValidation)}`,
                  borderRadius: '4px',
                  fontSize: '14px',
                  background: '#f8f9fa',
                  flex: 1,
                  color: numberValidation.level === 'error' ? '#b91c1c' : (numberValidation.level === 'warn' ? '#b45309' : undefined),
                  fontWeight: numberValidation.level !== 'ok' ? 600 : 400
                }}>
                  {invoiceNumber}
                </div>
              )}
              
              <button
                onClick={() => setIsEditingNumber(!isEditingNumber)}
                style={{
                  background: 'none',
                  border: '1px solid #1d426a',
                  borderRadius: '4px',
                  padding: '6px',
                  cursor: 'pointer',
                  color: '#1d426a'
                }}
                title="Rechnungsnummer bearbeiten"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/>
                </svg>
              </button>
              
              {numberValidation.level !== 'ok' && numberValidation.message && (
                <span
                  style={{
                    color: numberValidation.level === 'error' ? '#dc3545' : '#d97706',
                    fontSize: '14px',
                    cursor: 'help'
                  }}
                  title={numberValidation.message}
                >
                  ⚠️
                </span>
              )}
            </div>
            {numberValidation.level !== 'ok' && numberValidation.message && (
              <div style={{
                marginTop: 6,
                fontSize: 12,
                lineHeight: 1.35,
                color: numberValidation.level === 'error' ? '#b91c1c' : '#92400e',
                maxWidth: 420
              }}>
                {numberValidation.message}
              </div>
            )}
          </div>
          
          {/* Invoice Date */}
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Rechnungsdatum *
            </label>
            <input
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          {/* Period Start */}
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Leistungszeitraum von
            </label>
            <input
              type="date"
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
          
          {/* Period End */}
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Leistungszeitraum bis
            </label>
            <input
              type="date"
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
          </div>
        </div>
      </div>

      {/* Customer Information Section */}
      {selectedOrders.length > 0 && selectedOrders[0].customers && (
        <div style={{
          background: 'white',
          border: '1px solid #e0e0e0',
          borderRadius: '8px',
          padding: '2rem',
          marginBottom: '2rem'
        }}>
          {(() => {
            // Smart invoice address selection logic
            const customers = selectedOrders.map(order => order.customers);
            
            // Echte Rechnungsadresse nur bei Straße/Ort (nicht nur billing_country)
            const customersWithBillingAddress = customers.filter(customer => 
              customer.billing_street || customer.billing_location
            );
            
            // If any customer has billing address, use the first one with billing address
            // Otherwise, use the first customer (fallback to main address)
            const selectedCustomer = customersWithBillingAddress.length > 0 
              ? customersWithBillingAddress[0] 
              : customers[0];
            
            const hasBillingAddress = !!(selectedCustomer.billing_street || selectedCustomer.billing_location);
            const usingFallback = !hasBillingAddress;
            const displayStreet = hasBillingAddress
              ? (selectedCustomer.billing_street || selectedCustomer.street)
              : selectedCustomer.street;
            const displayLocation = hasBillingAddress
              ? (selectedCustomer.billing_location || selectedCustomer.location)
              : selectedCustomer.location;
            const rawCountry = hasBillingAddress
              ? (selectedCustomer.billing_country || selectedCustomer.country)
              : (selectedCustomer.country || selectedCustomer.billing_country);
            const displayCountry = isAustriaCountry(rawCountry)
              ? 'Österreich'
              : (rawCountry
                ? (/^(de|deutschland|germany)$/i.test(String(rawCountry).trim()) ? 'Deutschland' : rawCountry)
                : '');
            
            return (
              <div style={{ position: 'relative' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1.5rem' }}>
                  <h2 style={{ color: '#1d426a', margin: 0 }}>Rechnungsadresse</h2>
                  {usingFallback && (
                    <span 
                      style={{ 
                        color: '#dc3545', 
                        fontSize: '14px',
                        cursor: 'help',
                        position: 'relative',
                        top: '-2px'
                      }}
                      title="Achtung: Aufgrund von nicht vorhandener Rechnungsadresse in der Datenbank der Akustiker, wurde die Filialadresse genommen"
                    >
                      ⚠️
                    </span>
                  )}
                </div>
                
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '2rem',
                  fontSize: '14px',
                  lineHeight: '1.6'
                }}>
                  <div>
                    <div style={{ fontWeight: '600', color: '#1d426a', marginBottom: '0.5rem' }}>
                      Rechnungsempfänger:
                    </div>
                    <div style={{ color: '#333' }}>
                      {selectedCustomer.company && (
                        <div style={{ fontWeight: '500' }}>{selectedCustomer.company}</div>
                      )}
                      {selectedCustomer.contact_person && (
                        <div style={{ fontStyle: 'italic', color: '#666' }}>
                          Ansprechpartner: {selectedCustomer.contact_person}
                        </div>
                      )}
                    </div>
                  </div>
                  
                  <div>
                    <div style={{ fontWeight: '600', color: '#1d426a', marginBottom: '0.5rem' }}>
                      Adresse:
                    </div>
                    <div style={{ color: '#333' }}>
                      {displayStreet && (
                        <div>{displayStreet}</div>
                      )}
                      {displayLocation && (
                        <div>{displayLocation}</div>
                      )}
                      {displayCountry && (
                        <div style={{ marginBottom: selectedCustomer.ust_id ? '4px' : 0 }}>
                          {displayCountry}
                        </div>
                      )}
                      {selectedCustomer.ust_id && (
                        <div>USt-ID-Nr.: {selectedCustomer.ust_id}</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Invoice Items Table */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: '8px',
        padding: '2rem'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
          <h2 style={{ color: '#1d426a', margin: 0 }}>Rechnungspositionen ({selectedOrders.length + manualItems.length})</h2>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            {/* Sorting Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginRight: '16px' }}>
              <label style={{ fontSize: '14px', fontWeight: '500', color: '#333' }}>Sortieren nach:</label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                style={{
                  padding: '6px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  background: 'white',
                  cursor: 'pointer'
                }}
              >
                <option value="datum">Datum</option>
                <option value="filiale">Filiale</option>
              </select>
              <button
                onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                style={{
                  padding: '6px 8px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  background: 'white',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
                title={sortOrder === 'asc' ? 'Aufsteigend' : 'Absteigend'}
              >
                {sortOrder === 'asc' ? '↑' : '↓'}
              </button>
            </div>
            
            <button
              onClick={() => handleAddManualItem('positive')}
              style={{
                background: '#28a745',
                color: 'white',
                border: 'none',
                padding: '8px 12px',
                borderRadius: '4px',
                fontSize: '14px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                transition: 'all 0.2s ease'
              }}
              title="Positive Position hinzufügen"
              onMouseEnter={(e) => {
                e.target.style.background = '#218838';
                e.target.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(e) => {
                e.target.style.background = '#28a745';
                e.target.style.transform = 'scale(1)';
              }}
            >
              <span style={{ fontSize: '16px', fontWeight: 'bold' }}>+</span>
              Position
            </button>
            <button
              onClick={() => handleAddManualItem('negative')}
              style={{
                background: '#dc3545',
                color: 'white',
                border: 'none',
                padding: '8px 12px',
                borderRadius: '4px',
                fontSize: '14px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                transition: 'all 0.2s ease'
              }}
              title="Negative Position hinzufügen (Gutschrift)"
              onMouseEnter={(e) => {
                e.target.style.background = '#c82333';
                e.target.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(e) => {
                e.target.style.background = '#dc3545';
                e.target.style.transform = 'scale(1)';
              }}
            >
              <span style={{ fontSize: '16px', fontWeight: 'bold' }}>−</span>
              Gutschrift
            </button>
          </div>
        </div>
        
        {selectedOrders.length === 0 ? (
          <p style={{ color: '#666', textAlign: 'center', padding: '2rem' }}>
            Keine Reparaturaufträge ausgewählt.
          </p>
        ) : (
          <>
            {/* Table Header */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: '100px 120px 2fr 1.5fr 100px 80px 80px 100px 60px',
              gap: '12px',
              padding: '12px',
              background: '#f8f9fa',
              borderRadius: '6px',
              fontWeight: '600',
              fontSize: '14px',
              color: '#333',
              marginBottom: '1rem'
            }}>
              <div>Datum</div>
              <div>Kommission</div>
              <div>Reparatur</div>
              <div>Filiale</div>
              <div style={{ textAlign: 'right' }}>Rep.kosten</div>
              <div style={{ textAlign: 'right' }}>Porto</div>
              <div style={{ textAlign: 'right' }}>MwSt.</div>
              <div style={{ textAlign: 'right' }}>Gesamt</div>
              <div style={{ textAlign: 'center' }}>Aktion</div>
            </div>
            
            {/* Table Rows - Repair Orders */}
            {selectedOrders
              .sort((a, b) => {
                if (sortBy === 'datum') {
                  // Sort by date, then by filiale for same dates
                  const dateA = new Date(a.werkstattausgang || 0);
                  const dateB = new Date(b.werkstattausgang || 0);
                  if (dateA.getTime() !== dateB.getTime()) {
                    return sortOrder === 'asc' 
                      ? dateA.getTime() - dateB.getTime() // Oldest first
                      : dateB.getTime() - dateA.getTime(); // Newest first
                  }
                  // Same date: sort by filiale
                  const filialeA = a.customers?.branch || '';
                  const filialeB = b.customers?.branch || '';
                  return filialeA.localeCompare(filialeB);
                } else if (sortBy === 'filiale') {
                  // Sort by filiale, then by date for same filiales
                  const filialeA = a.customers?.branch || '';
                  const filialeB = b.customers?.branch || '';
                  if (filialeA !== filialeB) {
                    return filialeA.localeCompare(filialeB);
                  }
                  // Same filiale: sort by date
                  const dateA = new Date(a.werkstattausgang || 0);
                  const dateB = new Date(b.werkstattausgang || 0);
                  return sortOrder === 'asc' 
                    ? dateA.getTime() - dateB.getTime() // Oldest first
                    : dateB.getTime() - dateA.getTime(); // Newest first
                }
                return 0;
              })
              .map((order, index) => {
              // Calculate repair costs
              const repairCost = calculateRepairCost(order);
              const portoCost = calculatePorto(order);
              const taxRate = order.customers?.country === 'Österreich' ? 0 : 0.19;
              const subtotal = repairCost + portoCost;
              const taxAmount = subtotal * taxRate;
              const total = subtotal + taxAmount;
              
              return (
                <div key={order.id} style={{
                  display: 'grid',
                  gridTemplateColumns: '100px 120px 2fr 1.5fr 100px 80px 80px 100px 60px',
                  gap: '12px',
                  padding: '12px',
                  border: '1px solid #e0e0e0',
                  borderRadius: '6px',
                  fontSize: '14px',
                  alignItems: 'center',
                  marginBottom: '0.5rem'
                }}>
                  <div>
                    {order.werkstattausgang 
                      ? new Date(order.werkstattausgang).toLocaleDateString('de-DE')
                      : '-'
                    }
                  </div>
                  <div style={{ fontWeight: '500' }}>{order.kommission || '-'}</div>
                  <div style={{ fontSize: '13px', lineHeight: '1.3' }}>
                    {getRepairDescription(order)}
                  </div>
                  <div>{order.customers?.branch || '-'}</div>
                  <div style={{ textAlign: 'right', fontWeight: '500' }}>
                    {repairCost.toFixed(2)}€
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {portoCost.toFixed(2)}€
                  </div>
                  <div style={{ textAlign: 'right', fontSize: '12px', color: '#666' }}>
                    {(taxRate * 100).toFixed(0)}%
                  </div>
                  <div style={{ textAlign: 'right', fontWeight: '600', color: '#1d426a' }}>
                    {total.toFixed(2)}€
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <button
                      style={{
                        background: 'none',
                        border: '1px solid #dc3545',
                        color: '#dc3545',
                        padding: '4px 8px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        fontSize: '12px',
                        transition: 'all 0.2s ease'
                      }}
                      title="Position entfernen"
                      onClick={() => {
                        const updatedOrders = selectedOrders.filter(o => o.id !== order.id);
                        setSelectedOrders(updatedOrders);
                      }}
                      onMouseEnter={(e) => {
                        e.target.style.background = '#dc3545';
                        e.target.style.color = 'white';
                        e.target.style.transform = 'scale(1.05)';
                      }}
                      onMouseLeave={(e) => {
                        e.target.style.background = 'none';
                        e.target.style.color = '#dc3545';
                        e.target.style.transform = 'scale(1)';
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}
            
            {/* Table Rows - Manual Items */}
            {manualItems.map((item) => {
              const taxRate = selectedOrders[0]?.customers?.country === 'Österreich' ? 0 : 0.19;
              const lineNet = getManualItemLineTotal(item);
              const taxAmount = lineNet * taxRate;
              const total = lineNet + taxAmount;
              
              return (
                <div key={`manual-${item.id}`} style={{
                  display: 'grid',
                  gridTemplateColumns: '100px 120px 2fr 1.5fr 100px 80px 80px 100px 60px',
                  gap: '12px',
                  padding: '12px',
                  border: '1px solid #e0e0e0',
                  borderRadius: '6px',
                  fontSize: '14px',
                  alignItems: 'center',
                  marginBottom: '0.5rem',
                  background: lineNet < 0 ? '#fff5f5' : '#f0f8f0'
                }}>
                  <div>-</div>
                  <div>{getManualItemKommission(item) || '—'}</div>
                  <div style={{ fontSize: '13px', lineHeight: '1.3', fontStyle: 'italic' }}>
                    {item.description}
                  </div>
                  <div>-</div>
                  <div style={{ textAlign: 'right', fontWeight: '500', color: lineNet < 0 ? '#dc3545' : '#333' }}>
                    {formatGermanDecimal(lineNet)}€
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    0,00€
                  </div>
                  <div style={{ textAlign: 'right', fontSize: '12px', color: '#666' }}>
                    {(taxRate * 100).toFixed(0)}%
                  </div>
                  <div style={{ textAlign: 'right', fontWeight: '600', color: lineNet < 0 ? '#dc3545' : '#28a745' }}>
                    {formatGermanDecimal(total)}€
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <button
                      style={{
                        background: 'none',
                        border: '1px solid #dc3545',
                        color: '#dc3545',
                        padding: '4px 8px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        fontSize: '12px',
                        transition: 'all 0.2s ease'
                      }}
                      title="Position entfernen"
                      onClick={() => handleRemoveManualItem(item.id)}
                      onMouseEnter={(e) => {
                        e.target.style.background = '#dc3545';
                        e.target.style.color = 'white';
                        e.target.style.transform = 'scale(1.05)';
                      }}
                      onMouseLeave={(e) => {
                        e.target.style.background = 'none';
                        e.target.style.color = '#dc3545';
                        e.target.style.transform = 'scale(1)';
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}
            
            {/* Summary Row */}
            {(() => {
              const { totalRepairCost, totalPorto, totalManualAmount, subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();
              
              return (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: '100px 120px 2fr 1.5fr 100px 80px 80px 100px 60px',
                  gap: '12px',
                  padding: '12px',
                  background: '#f8f9fa',
                  borderRadius: '6px',
                  fontWeight: '600',
                  fontSize: '14px',
                  color: '#1d426a',
                  marginTop: '1rem',
                  borderTop: '2px solid #1d426a'
                }}>
                  <div></div>
                  <div></div>
                  <div>SUMME</div>
                  <div></div>
                  <div style={{ textAlign: 'right' }}>
                    {formatGermanDecimal(totalRepairCost + totalManualAmount)}€
                  </div>
                  <div style={{ textAlign: 'right' }}>{formatGermanDecimal(totalPorto)}€</div>
                  <div style={{ textAlign: 'right' }}>{formatGermanDecimal(totalTax)}€</div>
                  <div style={{ textAlign: 'right', fontSize: '16px' }}>{formatGermanDecimal(grandTotal)}€</div>
                  <div></div>
                </div>
              );
            })()}

            {/* Endsumme */}
            {(() => {
              const { subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();
              return (
                <div style={{
                  marginTop: '1.5rem',
                  padding: '1rem 1.5rem',
                  background: '#eef3f8',
                  border: '2px solid #1d426a',
                  borderRadius: '8px',
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '2rem',
                  alignItems: 'center',
                  flexWrap: 'wrap'
                }}>
                  <div><strong>Netto:</strong> {formatGermanDecimal(subtotal)} €</div>
                  <div><strong>MwSt {(taxRate * 100).toFixed(0)}%:</strong> {formatGermanDecimal(totalTax)} €</div>
                  <div style={{ fontSize: '18px', fontWeight: 700, color: '#1d426a' }}>
                    <strong>Endbetrag:</strong> {formatGermanDecimal(grandTotal)} €
                  </div>
                </div>
              );
            })()}
          </>
        )}
        
        {selectedOrders.length > 0 && (
          <div style={{ marginTop: '2rem', display: 'flex', justifyContent: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <button
              onClick={handleInvoiceExcelExport}
              style={{
                background: '#217346',
                color: 'white',
                border: 'none',
                padding: '12px 16px',
                borderRadius: '6px',
                fontSize: '14px',
                fontWeight: '500',
                cursor: 'pointer',
                transition: 'all 0.2s ease'
              }}
              title="Positionen als Excel-Datei exportieren"
            >
              Excel exportieren
            </button>
            <button
              onClick={handleInvoicePDFExport}
              style={{
                background: '#1d426a',
                color: 'white',
                border: 'none',
                padding: '12px 16px',
                borderRadius: '6px',
                fontSize: '14px',
                fontWeight: '500',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}
              title="PDF exportieren"
              onMouseEnter={(e) => {
                e.target.style.background = '#16365a';
                e.target.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(e) => {
                e.target.style.background = '#1d426a';
                e.target.style.transform = 'scale(1)';
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
              </svg>
            </button>
            
            <button
              onClick={handleSaveInvoice}
              style={{
                background: '#1d426a',
                color: 'white',
                border: 'none',
                padding: '12px 24px',
                borderRadius: '6px',
                fontSize: '16px',
                fontWeight: '500',
                cursor: 'pointer',
                transition: 'all 0.2s ease'
              }}
              onMouseEnter={(e) => {
                e.target.style.background = '#16365a';
                e.target.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(e) => {
                e.target.style.background = '#1d426a';
                e.target.style.transform = 'scale(1)';
              }}
            >
              {isAutoSaving ? 'Auto-Speichern...' : 'Speichern als Entwurf'}
            </button>
            {hasUnsavedChanges && !isAutoSaving && (
              <span style={{ 
                fontSize: '12px', 
                color: '#ffc107', 
                marginLeft: '8px',
                fontWeight: '500'
              }}>
                • Ungespeicherte Änderungen
              </span>
            )}
          </div>
        )}
      </div>

      {/* Manual Item Modal */}
      {showManualItemModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: 'white',
            borderRadius: '8px',
            padding: '2rem',
            width: '500px',
            maxWidth: '90vw'
          }}>
            <h3 style={{ 
              color: '#1d426a', 
              marginBottom: '1.5rem', 
              textAlign: 'center' 
            }}>
              {manualItemType === 'positive' ? 'Positive Position hinzufügen' : 'Gutschrift hinzufügen'}
            </h3>
            
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ 
                display: 'block', 
                marginBottom: '0.5rem', 
                fontWeight: '500', 
                color: '#333' 
              }}>
                Beschreibung *
              </label>
              <input
                type="text"
                value={manualItemForm.description}
                onChange={(e) => setManualItemForm(prev => ({ ...prev, description: e.target.value }))}
                placeholder={manualItemType === 'positive' ? 'z.B. Zusätzliche Beratung' : 'z.B. Gutschrift von Juli 2025'}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
            
            <div style={{ marginBottom: '2rem' }}>
              <label style={{ 
                display: 'block', 
                marginBottom: '0.5rem', 
                fontWeight: '500', 
                color: '#333' 
              }}>
                Betrag * (€)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={manualItemForm.amount}
                onChange={(e) => setManualItemForm(prev => ({ ...prev, amount: e.target.value }))}
                placeholder="0.00"
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
            
            <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setShowManualItemModal(false)}
                style={{
                  background: '#6c757d',
                  color: 'white',
                  border: 'none',
                  padding: '10px 20px',
                  borderRadius: '6px',
                  fontSize: '14px',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease'
                }}
                onMouseEnter={(e) => {
                  e.target.style.background = '#5a6268';
                  e.target.style.transform = 'scale(1.02)';
                }}
                onMouseLeave={(e) => {
                  e.target.style.background = '#6c757d';
                  e.target.style.transform = 'scale(1)';
                }}
              >
                Abbrechen
              </button>
              
              <button
                onClick={handleSaveManualItem}
                style={{
                  background: manualItemType === 'positive' ? '#28a745' : '#dc3545',
                  color: 'white',
                  border: 'none',
                  padding: '10px 20px',
                  borderRadius: '6px',
                  fontSize: '14px',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease'
                }}
                onMouseEnter={(e) => {
                  e.target.style.background = manualItemType === 'positive' ? '#218838' : '#c82333';
                  e.target.style.transform = 'scale(1.02)';
                }}
                onMouseLeave={(e) => {
                  e.target.style.background = manualItemType === 'positive' ? '#28a745' : '#dc3545';
                  e.target.style.transform = 'scale(1)';
                }}
              >
                {manualItemType === 'positive' ? 'Position hinzufügen' : 'Gutschrift hinzufügen'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Invoice Edit Page Component
const RechnungBearbeitenPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [invoice, setInvoice] = useState(null);
  const [invoiceItems, setInvoiceItems] = useState([]);
  const [selectedOrders, setSelectedOrders] = useState([]);
  const [availableOrders, setAvailableOrders] = useState([]);
  const [originalRepairOrderIds, setOriginalRepairOrderIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  
  // Invoice form state
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [isEditingNumber, setIsEditingNumber] = useState(false);
  const [numberValidation, setNumberValidation] = useState({
    level: 'ok',
    isValid: true,
    message: '',
    expectedNext: null
  });
  const [originalInvoiceNumber, setOriginalInvoiceNumber] = useState('');
  
  // Manual item state
  const [manualItems, setManualItems] = useState([]);
  const [showManualItemModal, setShowManualItemModal] = useState(false);
  const [manualItemType, setManualItemType] = useState('positive');
  const [manualItemForm, setManualItemForm] = useState({ description: '', amount: '' });

  // Sorting state
  const [sortBy, setSortBy] = useState('datum'); // 'datum' or 'filiale'
  const [sortOrder, setSortOrder] = useState('asc'); // 'asc' or 'desc'
  
  // Auto-save state
  const [autoSaveTimeout, setAutoSaveTimeout] = useState(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);

  const validateEditInvoiceNumber = async (number) => {
    const result = await evaluateInvoiceNumber(supabase, number, {
      excludeInvoiceId: id,
      originalNumber: originalInvoiceNumber || null
    });
    setNumberValidation(result);
    return result;
  };

  useEffect(() => {
    loadInvoice();
    loadAvailableRepairOrders();
  }, [id]);

  const loadInvoice = async () => {
    try {
      setLoading(true);
      
      // Load invoice with customer data
      const { data: invoiceData, error: invoiceError } = await supabase
        .from('invoices')
        .select(`
          *,
          customer:customers(
            id,
            company,
            branch,
            contact_person,
            street,
            location,
            country,
            billing_street,
            billing_location,
            billing_country,
            ust_id
          )
        `)
        .eq('id', id)
        .single();

      if (invoiceError) throw invoiceError;

      // Load invoice items with repair order data
      const { data: itemsData, error: itemsError } = await supabase
        .from('invoice_items')
        .select(`
          *,
          repair_order:repair_orders(
            id,
            kommission,
            hersteller,
            geraetetyp,
            seriennummer,
            werkstattausgang,
            freigabe,
            nettopreis,
            porto,
            manual_porto,
            austria_arbeitszeit,
            kulanz,
            customers:customers(
              id,
              company,
              branch,
              street,
              location,
              country
            )
          )
        `)
        .eq('invoice_id', id)
        .order('position');

      if (itemsError) throw itemsError;

      // Separate repair order items from manual items
      const repairOrderItems = itemsData.filter(item => item.repair_order_id);
      const manualItemsData = itemsData.filter(item => !item.repair_order_id);

      setInvoice(invoiceData);
      setInvoiceItems(repairOrderItems);
      setOriginalRepairOrderIds(
        repairOrderItems.map((item) => item.repair_order_id).filter(Boolean)
      );
      setManualItems(manualItemsData.map(item => ({
        id: item.id,
        type: item.line_total >= 0 ? 'positive' : 'negative',
        description: item.description,
        amount: Math.abs(item.line_total ?? item.repair_amount ?? 0),
        line_total: item.line_total ?? item.repair_amount ?? 0
      })));

      // Set form state
      setInvoiceNumber(invoiceData.invoice_number);
      setOriginalInvoiceNumber(invoiceData.invoice_number || '');
      setNumberValidation({ level: 'ok', isValid: true, message: '', expectedNext: null });
      setInvoiceDate(invoiceData.invoice_date);
      setPeriodStart(invoiceData.period_start);
      setPeriodEnd(invoiceData.period_end);
      
    } catch (error) {
      console.error('Error loading invoice:', error);
      alert('Fehler beim Laden der Rechnung: ' + error.message);
    } finally {
      setLoading(false);
    }
  };

  // Auto-save function (without redirect)
  const handleAutoSave = async () => {
    if (isAutoSaving || !invoice) return;
    
    try {
      setIsAutoSaving(true);
      
      const { subtotal, taxRate, totalTax: taxAmount, grandTotal: totalAmount } = calculateInvoiceTotals();
      
      // Update invoice
      const { error: updateError } = await supabase
        .from('invoices')
        .update({
          invoice_number: invoiceNumber,
          invoice_date: invoiceDate,
          period_start: periodStart,
          period_end: periodEnd,
          subtotal: subtotal,
          tax_amount: taxAmount,
          tax_rate: taxRate,
          total_amount: totalAmount,
          updated_at: new Date().toISOString()
        })
        .eq('id', id);

      if (updateError) throw updateError;

      // Delete existing invoice items (we'll recreate them)
      const { error: deleteError } = await supabase
        .from('invoice_items')
        .delete()
        .eq('invoice_id', id);

      if (deleteError) throw deleteError;

      const allOrders = [...invoiceItems, ...selectedOrders];

      // Create new invoice items for repair orders
      const repairOrderItems = allOrders.map((order, index) => ({
        invoice_id: id,
        repair_order_id: order.repair_order_id || order.id,
        position: index + 1,
        date_performed: order.werkstattausgang || order.date_performed,
        kommission: order.kommission,
        description: getRepairDescription(order),
        filiale: order.customers?.branch || order.filiale || '',
        repair_amount: parseFloat(order.nettopreis || order.repair_amount || 0),
        porto: parseFloat(order.porto || 0),
        line_total: parseFloat((order.nettopreis || order.repair_amount || 0) + (order.porto || 0)),
        created_at: new Date().toISOString()
      }));

      // Create manual items
      const manualItemsData = manualItems.map((item, index) => {
        const lineTotal = getManualItemLineTotal(item);
        return {
          invoice_id: id,
          repair_order_id: null,
          position: allOrders.length + index + 1,
          date_performed: null,
          kommission: getManualItemKommission(item) || null,
          description: item.description,
          filiale: null,
          repair_amount: lineTotal,
          porto: 0.0,
          line_total: lineTotal,
          created_at: new Date().toISOString()
        };
      });

      // Insert all items
      const allItems = [...repairOrderItems, ...manualItemsData];
      if (allItems.length > 0) {
        const { error: itemsError } = await supabase
          .from('invoice_items')
          .insert(allItems);

        if (itemsError) throw itemsError;
      }

      // Sync repair-order statuses: kept = draft, removed from invoice = free again
      const keptIds = allOrders
        .map((order) => order.repair_order_id || order.id)
        .filter(Boolean);
      const removedIds = originalRepairOrderIds.filter((rid) => !keptIds.includes(rid));

      if (removedIds.length > 0) {
        const { error: freeError } = await supabase
          .from('repair_orders')
          .update({ invoice_status: null })
          .in('id', removedIds);
        if (freeError) throw freeError;
      }

      if (keptIds.length > 0) {
        const { error: statusError } = await supabase
          .from('repair_orders')
          .update({ invoice_status: 'draft' })
          .in('id', keptIds);
        if (statusError) throw statusError;
      }

      setOriginalRepairOrderIds(keptIds);
      setHasUnsavedChanges(false);
      console.log('Auto-save completed successfully');
      
    } catch (error) {
      console.error('Error during auto-save:', error);
    } finally {
      setIsAutoSaving(false);
    }
  };

  // Set up auto-save timer
  useEffect(() => {
    if (hasUnsavedChanges && invoice) {
      // Clear existing timeout
      if (autoSaveTimeout) {
        clearTimeout(autoSaveTimeout);
      }
      
      // Set new timeout for 30 seconds
      const timeout = setTimeout(() => {
        handleAutoSave();
      }, 30000);
      
      setAutoSaveTimeout(timeout);
      
      return () => clearTimeout(timeout);
    }
  }, [hasUnsavedChanges, invoice]);

  // Track form changes
  useEffect(() => {
    setHasUnsavedChanges(true);
  }, [
    invoiceNumber, invoiceDate, periodStart, periodEnd, invoiceItems, selectedOrders, manualItems
  ]);

  // Browser warning for unsaved changes
  useUnsavedChangesWarning(hasUnsavedChanges);

  const handleSave = async () => {
    try {
      if (!invoice?.customer?.billing_country) {
        alert(
          'Rechnungsland fehlt.\n\n' +
            `Beim Akustiker „${invoice?.customer?.company || 'Unbekannt'}“ ist kein Rechnungsland gesetzt.\n` +
            'Bitte unter Akustiker Deutschland oder Österreich als Rechnungsland wählen.'
        );
        return;
      }

      const nrCheck = await validateEditInvoiceNumber(invoiceNumber);
      if (!nrCheck.isValid) {
        alert(nrCheck.message || 'Bitte korrigieren Sie die Rechnungsnummer.');
        return;
      }
      if (nrCheck.level === 'warn') {
        const ok = window.confirm(
          `${nrCheck.message}\n\nMöchten Sie die Rechnung trotzdem mit der Nummer ${String(invoiceNumber).trim()} speichern?`
        );
        if (!ok) return;
      }

      setSaving(true);
      
      const { subtotal, taxRate, totalTax: taxAmount, grandTotal: totalAmount } = calculateInvoiceTotals();
      
      // Update invoice
      const { error: updateError } = await supabase
        .from('invoices')
        .update({
          invoice_number: invoiceNumber,
          invoice_date: invoiceDate,
          period_start: periodStart,
          period_end: periodEnd,
          subtotal: subtotal,
          tax_amount: taxAmount,
          tax_rate: taxRate,
          total_amount: totalAmount,
          updated_at: new Date().toISOString()
        })
        .eq('id', id);

      if (updateError) throw updateError;

      // Delete existing invoice items (we'll recreate them)
      const { error: deleteError } = await supabase
        .from('invoice_items')
        .delete()
        .eq('invoice_id', id);

      if (deleteError) throw deleteError;

      const allOrders = [...invoiceItems, ...selectedOrders];

      // Create new invoice items for repair orders
      const repairOrderItems = allOrders.map((order, index) => ({
        invoice_id: id,
        repair_order_id: order.repair_order_id || order.id, // Handle both existing and new orders
        position: index + 1,
        date_performed: order.werkstattausgang || order.date_performed,
        kommission: order.kommission,
        description: getRepairDescription(order),
        filiale: order.customers?.branch || order.filiale || '',
        repair_amount: parseFloat(order.nettopreis || order.repair_amount || 0),
        porto: parseFloat(order.porto || 0),
        line_total: parseFloat((order.nettopreis || order.repair_amount || 0) + (order.porto || 0)),
        created_at: new Date().toISOString()
      }));

      // Create manual items
      const manualItemsData = manualItems.map((item, index) => {
        const lineTotal = getManualItemLineTotal(item);
        return {
          invoice_id: id,
          repair_order_id: null,
          position: allOrders.length + index + 1,
          date_performed: null,
          kommission: getManualItemKommission(item) || null,
          description: item.description,
          filiale: null,
          repair_amount: lineTotal,
          porto: 0.0,
          line_total: lineTotal,
          created_at: new Date().toISOString()
        };
      });

      // Insert all items
      const allItems = [...repairOrderItems, ...manualItemsData];
      if (allItems.length > 0) {
        const { error: itemsError } = await supabase
          .from('invoice_items')
          .insert(allItems);

        if (itemsError) throw itemsError;
      }

      // Sync repair-order statuses: kept = draft, removed from invoice = free again
      const keptIds = allOrders
        .map((order) => order.repair_order_id || order.id)
        .filter(Boolean);
      const removedIds = originalRepairOrderIds.filter((rid) => !keptIds.includes(rid));

      if (removedIds.length > 0) {
        const { error: freeError } = await supabase
          .from('repair_orders')
          .update({ invoice_status: null })
          .in('id', removedIds);
        if (freeError) throw freeError;
      }

      if (keptIds.length > 0) {
        const { error: statusError } = await supabase
          .from('repair_orders')
          .update({ invoice_status: 'draft' })
          .in('id', keptIds);
        if (statusError) throw statusError;
      }

      setOriginalRepairOrderIds(keptIds);
      
      alert('Rechnung erfolgreich gespeichert!');
      
      // Clear unsaved changes flag
      setHasUnsavedChanges(false);
      
      navigate('/erstellte-rechnungen');
      
    } catch (error) {
      console.error('Error saving invoice:', error);
      alert('Fehler beim Speichern: ' + error.message);
    } finally {
      setSaving(false);
    }
  };

  // Helper function to get repair description
  const getRepairDescription = (order) => {
    if (order.freigabe && order.freigabe !== 'einzelne Positionen') {
      const statusMap = {
        'garantie': 'Garantie',
        'reklamation': 'Reklamation', 
        'kulanz': 'Kulanz',
        'unrepariert zurück': 'Unrepariert zurück'
      };
      return statusMap[order.freigabe] || order.freigabe;
    }
    
    if (order.kv_repair === 'ja') {
      return 'Reparatur laut KV durchführen';
    }
    
    return 'Reparatur: Einzelne Positionen';
  };

  const calculateInvoiceTotals = () => calculateInvoicePositionTotals({
    repairItems: invoiceItems,
    manualItems,
    selectedOrders,
    customerCountry: invoice?.customer?.country
  });

  const handleExcelExport = () => {
    if (!invoice) return;

    const rows = buildInvoiceExcelRows({
      repairItems: invoiceItems,
      manualItems,
      selectedOrders,
      getRepairDescription
    });

    downloadInvoicePositionsExcel({
      invoiceNumber,
      rows,
      totals: calculateInvoiceTotals()
    });
  };

  // PDF Export function
  const handlePDFExport = () => {
    if (!invoice) return;
    
    // Prepare data in the format expected by the PDF export
    const allOrders = [...invoiceItems, ...selectedOrders];
    
    // Convert invoice items back to repair order format for PDF
    const selectedOrdersForPDF = allOrders.map(item => {
      if (item.repair_order) {
        // This is from invoiceItems with repair_order data
        return {
          ...item.repair_order,
          customers: item.repair_order.customers, // Keep original customer data for each order
          nettopreis: item.repair_amount || 0,
          repair_amount: item.repair_amount || 0, // Also provide as repair_amount for PDF compatibility
          porto: item.porto || 0,
          werkstattausgang: item.repair_order.werkstattausgang || item.date_performed,
          kommission: item.kommission || item.repair_order.kommission,
          freigabe: item.repair_order.freigabe,
          kv_repair: item.repair_order.kv_repair,
          bottom: item.repair_order.bottom
        };
      } else {
        // This is from selectedOrders (newly added)
        return {
          ...item,
          customers: invoice.customer,
          repair_amount: item.nettopreis || 0 // Ensure repair_amount is available
        };
      }
    });

    const invoiceData = {
      invoiceNumber: invoiceNumber,
      invoiceDate: invoiceDate,
      periodStart: periodStart,
      periodEnd: periodEnd,
      customer: invoice.customer,
      taxRate: invoice.customer?.country === 'Österreich' ? 0 : 0.19,
      forceReverseCharge: invoice.customer?.country === 'Österreich' || Number(invoice.tax_rate) === 0,
      manualItems: manualItems
    };

    // Import and use the PDF export function
    import('./invoicePdfExport.js').then(({ generateInvoicePDF }) => {
      generateInvoicePDF(invoiceData, selectedOrdersForPDF);
    }).catch(error => {
      console.error('Error loading PDF export:', error);
      alert('Fehler beim PDF-Export: ' + error.message);
    });
  };

  // Reset invoice to draft status
  const handleResetToDraft = async () => {
    if (window.confirm('Möchten Sie diese Rechnung wirklich als Entwurf zurücksetzen? Dadurch wird sie wieder bearbeitbar, aber der "Gesendet"-Status geht verloren.')) {
      try {
        setSaving(true);
        
        // Update invoice status to draft
        const { error: updateError } = await supabase
          .from('invoices')
          .update({
            status: 'draft',
            sent_at: null,
            updated_at: new Date().toISOString()
          })
          .eq('id', id);

        if (updateError) throw updateError;

        // Update associated repair orders status to draft
        const { data: invoiceItems, error: itemsError } = await supabase
          .from('invoice_items')
          .select('repair_order_id')
          .eq('invoice_id', id)
          .not('repair_order_id', 'is', null);

        if (itemsError) throw itemsError;

        if (invoiceItems && invoiceItems.length > 0) {
          const repairOrderIds = invoiceItems.map(item => item.repair_order_id);
          const { error: resetError } = await supabase
            .from('repair_orders')
            .update({ invoice_status: 'draft' })
            .in('id', repairOrderIds);

          if (resetError) throw resetError;
        }

        // Reload the invoice to reflect changes
        await loadInvoice();
        alert('Rechnung wurde erfolgreich als Entwurf zurückgesetzt!');
        
      } catch (error) {
        console.error('Error resetting invoice to draft:', error);
        alert('Fehler beim Zurücksetzen: ' + error.message);
      } finally {
        setSaving(false);
      }
    }
  };

  // Load available repair orders for adding to invoice
  const loadAvailableRepairOrders = async () => {
    try {
      const { data, error } = await supabase
        .from('repair_orders')
        .select(`
          *,
          customers (
            id,
            company,
            branch,
            street,
            location,
            country,
            email,
            invoice_email
          )
        `)
        .is('invoice_status', null) // Only unused repair orders
        .eq('archived', false)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setAvailableOrders(data || []);
    } catch (error) {
      console.error('Error loading available repair orders:', error);
    }
  };

  // Add repair order to invoice
  const handleAddRepairOrder = (repairOrder) => {
    if (!selectedOrders.find(order => order.id === repairOrder.id)) {
      setSelectedOrders(prev => [...prev, repairOrder]);
      setAvailableOrders(prev => prev.filter(order => order.id !== repairOrder.id));
    }
  };

  // Remove repair order from invoice
  const handleRemoveRepairOrder = (repairOrderId) => {
    const orderToRemove = selectedOrders.find(order => order.id === repairOrderId);
    if (orderToRemove) {
      setSelectedOrders(prev => prev.filter(order => order.id !== repairOrderId));
      setAvailableOrders(prev => [...prev, orderToRemove]);
    }
  };

  // Manual item functions
  const handleAddManualItem = () => {
    if (manualItemForm.description.trim() && manualItemForm.amount.trim()) {
      const newItem = {
        id: Date.now(), // Temporary ID
        type: manualItemType,
        description: manualItemForm.description.trim(),
        amount: Math.abs(parseFloat(manualItemForm.amount))
      };
      
      setManualItems(prev => [...prev, newItem]);
      setManualItemForm({ description: '', amount: '' });
      setShowManualItemModal(false);
    }
  };

  const handleRemoveManualItem = (itemId) => {
    setManualItems(prev => prev.filter(item => item.id !== itemId));
  };

  // Remove repair order from invoice
  const handleRemoveRepairOrderFromInvoice = (repairOrderId) => {
    setInvoiceItems(prev => prev.filter(item => item.repair_order_id !== repairOrderId));
  };

  if (loading) {
    return (
      <div style={{ 
        display: 'flex', 
        justifyContent: 'center', 
        alignItems: 'center', 
        height: '80vh',
        flexDirection: 'column',
        gap: '20px'
      }}>
        <div className="loading-spinner"></div>
        <p style={{ color: '#666', fontSize: '16px' }}>Lade Rechnung...</p>
      </div>
    );
  }

  if (!invoice) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <h2>Rechnung nicht gefunden</h2>
        <button onClick={() => navigate('/erstellte-rechnungen')}>
          Zurück zu Rechnungen
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: '2rem', maxWidth: '1200px', margin: '0 auto' }}>
      {/* Header */}
      <div style={{ 
        display: 'flex', 
        alignItems: 'center', 
        justifyContent: 'space-between',
        marginBottom: '2rem',
        paddingBottom: '1rem',
        borderBottom: '2px solid #1d426a'
      }}>
        <h1 style={{ 
          margin: 0, 
          color: '#1d426a', 
          fontSize: '2rem',
          fontWeight: '400'
        }}>
          Rechnung bearbeiten
        </h1>
        
        <button
          onClick={() => navigate('/erstellte-rechnungen')}
          style={{
            background: '#6c757d',
            color: 'white',
            border: 'none',
            padding: '10px 20px',
            borderRadius: '6px',
            cursor: 'pointer',
            fontSize: '14px',
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            e.target.style.background = '#5a6268';
            e.target.style.transform = 'scale(1.02)';
          }}
          onMouseLeave={(e) => {
            e.target.style.background = '#6c757d';
            e.target.style.transform = 'scale(1)';
          }}
        >
          Zurück zu Rechnungen
        </button>
      </div>

      {/* Invoice Information */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: '8px',
        padding: '2rem',
        marginBottom: '2rem',
        boxShadow: '0 1px 4px rgba(0,0,0,0.1)'
      }}>
        <h2 style={{ color: '#1d426a', marginBottom: '1.5rem' }}>Rechnungsinformationen</h2>
        
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '2.5rem', alignItems: 'end' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Rechnungsnummer *
            </label>
            <input
              type="text"
              value={invoiceNumber}
              onChange={(e) => {
                setInvoiceNumber(e.target.value);
                validateEditInvoiceNumber(e.target.value);
              }}
              style={{
                padding: '6px 10px',
                border: `2px solid ${invoiceNumberBorderColor(numberValidation)}`,
                borderRadius: '4px',
                fontSize: '14px',
                width: '100%',
                color: numberValidation.level === 'error' ? '#b91c1c' : (numberValidation.level === 'warn' ? '#b45309' : undefined),
                fontWeight: numberValidation.level !== 'ok' ? 600 : 400
              }}
            />
            {numberValidation.level !== 'ok' && numberValidation.message && (
              <div style={{
                marginTop: 6,
                fontSize: 12,
                lineHeight: 1.35,
                color: numberValidation.level === 'error' ? '#b91c1c' : '#92400e'
              }}>
                {numberValidation.message}
              </div>
            )}
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Rechnungsdatum *
            </label>
            <input
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              style={{
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                width: '100%'
              }}
            />
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Leistungszeitraum von *
            </label>
            <input
              type="date"
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              style={{
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                width: '100%'
              }}
            />
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500', color: '#333', fontSize: '14px' }}>
              Leistungszeitraum bis *
            </label>
            <input
              type="date"
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              style={{
                padding: '6px 10px',
                border: '1px solid #ddd',
                borderRadius: '4px',
                fontSize: '14px',
                width: '100%'
              }}
            />
          </div>
        </div>
      </div>

      {/* Customer Information */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: '8px',
        padding: '1.5rem',
        marginBottom: '1.5rem',
        boxShadow: '0 1px 4px rgba(0,0,0,0.1)'
      }}>
        <h3 style={{ 
          margin: '0 0 1rem 0', 
          color: '#1d426a',
          fontSize: '1.2rem',
          fontWeight: '500'
        }}>
          Rechnungsadresse
        </h3>
        
        <div style={{ fontSize: '14px', lineHeight: '1.4' }}>
          <div style={{ fontWeight: '600', marginBottom: '4px' }}>
            {invoice.customer.company}
          </div>
          <div style={{ marginBottom: '4px' }}>
            {invoice.customer.billing_street || invoice.customer.street}
          </div>
          {(() => {
            const hasBillingAddr = !!(invoice.customer.billing_street || invoice.customer.billing_location);
            const loc = hasBillingAddr
              ? (invoice.customer.billing_location || invoice.customer.location)
              : invoice.customer.location;
            const rawCountry = hasBillingAddr
              ? (invoice.customer.billing_country || invoice.customer.country)
              : (invoice.customer.country || invoice.customer.billing_country);
            const country = isAustriaCountry(rawCountry)
              ? 'Österreich'
              : (rawCountry ? (String(rawCountry).toLowerCase() === 'de' || String(rawCountry).toLowerCase().includes('deutsch') ? 'Deutschland' : rawCountry) : '');
            return (
              <div style={{ marginBottom: invoice.customer.ust_id ? '4px' : 0 }}>
                {[loc, country].filter(Boolean).join(', ')}
              </div>
            );
          })()}
          {invoice.customer.ust_id && (
            <div style={{ color: '#333' }}>
              USt-ID-Nr.: {invoice.customer.ust_id}
            </div>
          )}
        </div>
      </div>

      {/* Invoice Items */}
      <div style={{
        background: 'white',
        border: '1px solid #e0e0e0',
        borderRadius: '8px',
        padding: '2rem'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
          <h2 style={{ color: '#1d426a', margin: 0 }}>Rechnungspositionen ({invoiceItems.length + manualItems.length})</h2>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            {/* Sorting Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginRight: '16px' }}>
              <label style={{ fontSize: '14px', fontWeight: '500', color: '#333' }}>Sortieren nach:</label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                style={{
                  padding: '6px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  background: 'white',
                  cursor: 'pointer'
                }}
              >
                <option value="datum">Datum</option>
                <option value="filiale">Filiale</option>
              </select>
              <button
                onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                style={{
                  padding: '6px 8px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px',
                  background: 'white',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
                title={sortOrder === 'asc' ? 'Aufsteigend' : 'Absteigend'}
              >
                {sortOrder === 'asc' ? '↑' : '↓'}
              </button>
            </div>
            
            <button
              onClick={() => {
                setManualItemType('positive');
                setShowManualItemModal(true);
              }}
              style={{
                background: '#28a745',
                color: 'white',
                border: 'none',
                padding: '8px 12px',
                borderRadius: '4px',
                fontSize: '14px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              + Position
            </button>
            <button
              onClick={() => {
                setManualItemType('negative');
                setShowManualItemModal(true);
              }}
              style={{
                background: '#dc3545',
                color: 'white',
                border: 'none',
                padding: '8px 12px',
                borderRadius: '4px',
                fontSize: '14px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              - Gutschrift
            </button>
          </div>
        </div>

        {/* Detailed breakdown table */}
        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '1rem' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e0e0e0' }}>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Datum</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Kommission</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Beschreibung</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Filiale</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Reparatur</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Porto</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Gesamt</th>
              <th style={{ padding: '12px', textAlign: 'center', fontWeight: '600', color: '#333' }}>Aktion</th>
            </tr>
          </thead>
          <tbody>
            {/* Existing invoice items */}
            {invoiceItems
              .sort((a, b) => {
                if (sortBy === 'datum') {
                  // Sort by date, then by filiale for same dates
                  const dateA = new Date(a.date_performed || 0);
                  const dateB = new Date(b.date_performed || 0);
                  if (dateA.getTime() !== dateB.getTime()) {
                    return sortOrder === 'asc' 
                      ? dateA.getTime() - dateB.getTime() // Oldest first
                      : dateB.getTime() - dateA.getTime(); // Newest first
                  }
                  // Same date: sort by filiale
                  const filialeA = a.repair_order?.customers?.branch || '';
                  const filialeB = b.repair_order?.customers?.branch || '';
                  return filialeA.localeCompare(filialeB);
                } else if (sortBy === 'filiale') {
                  // Sort by filiale, then by date for same filiales
                  const filialeA = a.repair_order?.customers?.branch || '';
                  const filialeB = b.repair_order?.customers?.branch || '';
                  if (filialeA !== filialeB) {
                    return filialeA.localeCompare(filialeB);
                  }
                  // Same filiale: sort by date
                  const dateA = new Date(a.date_performed || 0);
                  const dateB = new Date(b.date_performed || 0);
                  return sortOrder === 'asc' 
                    ? dateA.getTime() - dateB.getTime() // Oldest first
                    : dateB.getTime() - dateA.getTime(); // Newest first
                }
                return 0;
              })
              .map((item, index) => (
              <tr key={item.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>
                  {item.date_performed ? new Date(item.date_performed).toLocaleDateString('de-DE') : '-'}
                </td>
                <td style={{ padding: '12px', fontSize: '14px', fontWeight: '500', textAlign: 'center' }}>
                  {item.kommission}
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>
                  {(() => {
                    // Use the same logic as getRepairDescription for consistency
                    const order = item.repair_order;
                    if (!order) return item.description;
                    
                    // Check for KV repair or kostenpflichtige Reparatur - always "einzelne Positionen"
                    if (order.freigabe === 'Reparatur laut KV durchführen' || order.freigabe === 'Kostenpflichtige Reparatur') {
                      return 'einzelne Positionen';
                    }
                    
                    // Check for specific status - just the word, no date or extra text
                    if (order.freigabe === 'Garantie') {
                      return 'Garantie';
                    }
                    if (order.freigabe === 'Reklamation') {
                      return 'Reklamation';
                    }
                    if (order.freigabe === 'Unrepariert zurückschicken') {
                      return 'Unrepariert zurück';
                    }
                    if (order.freigabe === 'Verschrotten') {
                      return 'Verschrotten';
                    }
                    
                    // Check for Kulanz - just "Kulanz"
                    if (order.kulanz) {
                      return 'Kulanz';
                    }
                    
                    // Default fallback
                    return item.description;
                  })()}
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>
                  {item.filiale}
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center', fontWeight: '500' }}>
                  {item.repair_amount?.toFixed(2)}€
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>
                  {item.porto?.toFixed(2)}€
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center', fontWeight: '600', color: '#1d426a' }}>
                  {item.line_total?.toFixed(2)}€
                </td>
                <td style={{ padding: '12px', textAlign: 'center' }}>
                  <button
                    onClick={() => handleRemoveRepairOrderFromInvoice(item.repair_order_id)}
                    style={{
                      background: '#dc3545',
                      color: 'white',
                      border: 'none',
                      padding: '4px 8px',
                      borderRadius: '4px',
                      fontSize: '12px',
                      cursor: 'pointer'
                    }}
                    title="Entfernen"
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
            
            {/* Manual items */}
            {manualItems.map((item) => {
              const lineNet = getManualItemLineTotal(item);
              return (
              <tr key={`manual-${item.id}`} style={{ 
                borderBottom: '1px solid #f0f0f0',
                backgroundColor: lineNet < 0 ? '#fff5f5' : '#f8f9fa'
              }}>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>-</td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>{getManualItemKommission(item) || '—'}</td>
                <td style={{ padding: '12px', fontSize: '14px', fontStyle: 'italic', textAlign: 'center' }}>
                  {item.description}
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>-</td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center', fontWeight: '500', color: lineNet < 0 ? '#dc3545' : '#333' }}>
                  {formatGermanDecimal(lineNet)}€
                </td>
                <td style={{ padding: '12px', fontSize: '14px', textAlign: 'center' }}>0,00€</td>
                <td style={{ 
                  padding: '12px', 
                  fontSize: '14px', 
                  textAlign: 'center', 
                  fontWeight: '600',
                  color: lineNet < 0 ? '#dc3545' : '#28a745'
                }}>
                  {formatGermanDecimal(lineNet)}€
                </td>
                <td style={{ padding: '12px', textAlign: 'center' }}>
                  <button
                    onClick={() => handleRemoveManualItem(item.id)}
                    style={{
                      background: '#dc3545',
                      color: 'white',
                      border: 'none',
                      padding: '4px 8px',
                      borderRadius: '4px',
                      fontSize: '12px',
                      cursor: 'pointer'
                    }}
                    title="Entfernen"
                  >
                    ✕
                  </button>
                </td>
              </tr>
            );})}
          </tbody>
        </table>

        {(() => {
          const { subtotal, taxRate, totalTax, grandTotal } = calculateInvoiceTotals();
          return (
            <div style={{
              marginTop: '1.5rem',
              padding: '1rem 1.5rem',
              background: '#eef3f8',
              border: '2px solid #1d426a',
              borderRadius: '8px',
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '2rem',
              alignItems: 'center',
              flexWrap: 'wrap'
            }}>
              <div><strong>Netto:</strong> {formatGermanDecimal(subtotal)} €</div>
              <div><strong>MwSt {(taxRate * 100).toFixed(0)}%:</strong> {formatGermanDecimal(totalTax)} €</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: '#1d426a' }}>
                <strong>Endbetrag:</strong> {formatGermanDecimal(grandTotal)} €
              </div>
            </div>
          );
        })()}

        {/* Add repair order section */}
        {availableOrders.length > 0 && (
          <div style={{
            border: '1px solid #e0e0e0',
            borderRadius: '6px',
            padding: '1rem',
            marginTop: '1rem',
            backgroundColor: '#f8f9fa'
          }}>
            <h4 style={{ margin: '0 0 1rem 0', color: '#1d426a' }}>Verfügbare Reparaturaufträge hinzufügen</h4>
            <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
              {availableOrders.slice(0, 10).map(order => (
                <div key={order.id} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px',
                  borderBottom: '1px solid #e0e0e0',
                  fontSize: '14px'
                }}>
                  <div>
                    <strong>{order.kommission}</strong> - {order.customers?.company} - {order.nettopreis?.toFixed(2)}€
                  </div>
                  <button
                    onClick={() => handleAddRepairOrder(order)}
                    style={{
                      background: '#1d426a',
                      color: 'white',
                      border: 'none',
                      padding: '4px 8px',
                      borderRadius: '4px',
                      fontSize: '12px',
                      cursor: 'pointer'
                    }}
                  >
                    Hinzufügen
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Manual Item Modal */}
      {showManualItemModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: 'white',
            padding: '2rem',
            borderRadius: '8px',
            width: '400px',
            maxWidth: '90vw'
          }}>
            <h3 style={{ margin: '0 0 1rem 0', color: '#1d426a' }}>
              {manualItemType === 'positive' ? 'Position hinzufügen' : 'Gutschrift hinzufügen'}
            </h3>
            
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500' }}>
                Beschreibung *
              </label>
              <input
                type="text"
                value={manualItemForm.description}
                onChange={(e) => setManualItemForm(prev => ({ ...prev, description: e.target.value }))}
                placeholder="z.B. Zusätzliche Beratung"
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px'
                }}
              />
            </div>
            
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: '500' }}>
                Betrag (€) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={manualItemForm.amount}
                onChange={(e) => setManualItemForm(prev => ({ ...prev, amount: e.target.value }))}
                placeholder="0.00"
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  border: '1px solid #ddd',
                  borderRadius: '4px',
                  fontSize: '14px'
                }}
              />
            </div>
            
            <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end' }}>
              <button
                onClick={() => {
                  setShowManualItemModal(false);
                  setManualItemForm({ description: '', amount: '' });
                }}
                style={{
                  background: '#6c757d',
                  color: 'white',
                  border: 'none',
                  padding: '8px 16px',
                  borderRadius: '4px',
                  cursor: 'pointer'
                }}
              >
                Abbrechen
              </button>
              <button
                onClick={handleAddManualItem}
                disabled={!manualItemForm.description.trim() || !manualItemForm.amount.trim()}
                style={{
                  background: manualItemType === 'positive' ? '#28a745' : '#dc3545',
                  color: 'white',
                  border: 'none',
                  padding: '8px 16px',
                  borderRadius: '4px',
                  cursor: manualItemForm.description.trim() && manualItemForm.amount.trim() ? 'pointer' : 'not-allowed',
                  opacity: manualItemForm.description.trim() && manualItemForm.amount.trim() ? 1 : 0.6
                }}
              >
                {manualItemType === 'positive' ? 'Position hinzufügen' : 'Gutschrift hinzufügen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Action Buttons */}
      <div style={{ 
        display: 'flex', 
        gap: '1rem', 
        justifyContent: 'flex-end',
        marginTop: '2rem'
      }}>
        <button
          onClick={() => navigate('/erstellte-rechnungen')}
          disabled={saving}
          style={{
            background: '#6c757d',
            color: 'white',
            border: 'none',
            padding: '12px 24px',
            borderRadius: '6px',
            fontSize: '14px',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1,
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            if (!saving) {
              e.target.style.background = '#5a6268';
              e.target.style.transform = 'scale(1.02)';
            }
          }}
          onMouseLeave={(e) => {
            if (!saving) {
              e.target.style.background = '#6c757d';
              e.target.style.transform = 'scale(1)';
            }
          }}
        >
          Zurück zu Rechnungen
        </button>

        {/* Reset to Draft button - only show for sent invoices */}
        {invoice?.status === 'sent' && (
          <button
            onClick={handleResetToDraft}
            disabled={saving}
            style={{
              background: '#ffc107',
              color: '#212529',
              border: 'none',
              padding: '12px 24px',
              borderRadius: '6px',
              fontSize: '14px',
              cursor: saving ? 'not-allowed' : 'pointer',
              opacity: saving ? 0.6 : 1,
              transition: 'all 0.2s ease',
              fontWeight: '500'
            }}
            onMouseEnter={(e) => {
              if (!saving) {
                e.target.style.background = '#e0a800';
                e.target.style.transform = 'scale(1.02)';
              }
            }}
            onMouseLeave={(e) => {
              if (!saving) {
                e.target.style.background = '#ffc107';
                e.target.style.transform = 'scale(1)';
              }
            }}
          >
            Als Entwurf zurücksetzen
          </button>
        )}

        <button
          onClick={handleExcelExport}
          disabled={saving}
          style={{
            background: '#217346',
            color: 'white',
            border: 'none',
            padding: '12px 24px',
            borderRadius: '6px',
            fontSize: '14px',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1,
            transition: 'all 0.2s ease'
          }}
        >
          Excel exportieren
        </button>

        <button
          onClick={handlePDFExport}
          disabled={saving}
          style={{
            background: '#1d426a',
            color: 'white',
            border: 'none',
            padding: '12px 24px',
            borderRadius: '6px',
            fontSize: '14px',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1,
            transition: 'all 0.2s ease',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onMouseEnter={(e) => {
            if (!saving) {
              e.target.style.background = '#16365a';
              e.target.style.transform = 'scale(1.02)';
            }
          }}
          onMouseLeave={(e) => {
            if (!saving) {
              e.target.style.background = '#1d426a';
              e.target.style.transform = 'scale(1)';
            }
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
          </svg>
          PDF Export
        </button>
        
        <button
          onClick={handleSave}
          disabled={saving}
          style={{
            background: '#1d426a',
            color: 'white',
            border: 'none',
            padding: '12px 24px',
            borderRadius: '6px',
            fontSize: '14px',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1,
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            if (!saving) {
              e.target.style.background = '#16365a';
              e.target.style.transform = 'scale(1.02)';
            }
          }}
          onMouseLeave={(e) => {
            if (!saving) {
              e.target.style.background = '#1d426a';
              e.target.style.transform = 'scale(1)';
            }
          }}
        >
          {saving ? 'Speichern...' : (isAutoSaving ? 'Auto-Speichern...' : 'Änderungen speichern')}
        </button>
        {hasUnsavedChanges && !isAutoSaving && !saving && (
          <span style={{ 
            fontSize: '12px', 
            color: '#ffc107', 
            marginLeft: '8px',
            fontWeight: '500'
          }}>
            • Ungespeicherte Änderungen
          </span>
        )}
      </div>
    </div>
  );
};

// Wrapper component that can use useNavigate hook
function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const [userRole, setUserRole] = useState(() => getStoredRole() || 'mitarbeiter');
  const [authReady, setAuthReady] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);

  // Supabase-Session ist die einzige gültige Anmeldung (alte localStorage-Logins verfallen)
  useEffect(() => {
    let mounted = true;

    const applySession = (session) => {
      if (!mounted) return;
      if (session?.user) {
        const role = roleFromSessionUser(session.user);
        setIsLoggedIn(true);
        setUserRole(role);
        setStoredRole(role);
        try { localStorage.setItem('isLoggedIn', 'true'); } catch (_) { /* ignore */ }
      } else {
        setIsLoggedIn(false);
        setUserRole('mitarbeiter');
        clearStoredRole();
        try { localStorage.removeItem('isLoggedIn'); } catch (_) { /* ignore */ }
      }
    };

    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      applySession(session);
      if (mounted) setAuthReady(true);
    })();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  
  const [country, setCountry] = useState('DE');
  const [freigabe, setFreigabe] = useState('Keine angabe');
  const [kvMethod, setKvMethod] = useState('keine Angabe');
  const [kvFreigabeDate, setKvFreigabeDate] = useState('');
  const [fehler, setFehler] = useState({});
  const [arbeiten, setArbeiten] = useState({});
  const [arbeitenManual, setArbeitenManual] = useState({});
  const [kulanz, setKulanz] = useState(false);
  const [reklamationDate, setReklamationDate] = useState('');
  const [garantieDate, setGarantieDate] = useState('');
  const [kulanzPorto, setKulanzPorto] = useState('ja');
  const [manualPorto, setManualPorto] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customers, setCustomers] = useState([]);
  const [showCompanyDropdown, setShowCompanyDropdown] = useState(false);
  const [showBranchDropdown, setShowBranchDropdown] = useState(false);
  const [selectedCompany, setSelectedCompany] = useState(null);
  
  // Repair Order Details State
  const [kommission, setKommission] = useState('');
  const [hersteller, setHersteller] = useState('');
  const [geraetetyp, setGeraetetyp] = useState('');
  const [seriennummer, setSeriennummer] = useState('');
  const [seriennummerHint, setSeriennummerHint] = useState(null);
  const [werkstatteingang, setWerkstatteingang] = useState('');
  const [zubehoer, setZubehoer] = useState('');
  const [kvDate, setKvDate] = useState('');
  const [perMethod, setPerMethod] = useState('Fax');
  const [werkstattNotiz, setWerkstattNotiz] = useState('');
  const [werkstattDate, setWerkstattDate] = useState('');
  const [werkstattausgang, setWerkstattausgang] = useState('');
  
  // Manual Fehlerangaben State
  const [manualFehler1, setManualFehler1] = useState('');
  const [manualFehler2, setManualFehler2] = useState('');
  const [manualFehler3, setManualFehler3] = useState('');
  const [manualFehlerChecked1, setManualFehlerChecked1] = useState(false);
  const [manualFehlerChecked2, setManualFehlerChecked2] = useState(false);
  const [manualFehlerChecked3, setManualFehlerChecked3] = useState(false);
  
  // IDO/HDO State for Arbeitszeit pricing
  const [idoHdo, setIdoHdo] = useState('IDO');
  const [austriaArbeitszeit, setAustriaArbeitszeit] = useState('26'); // '26' or '22'
  
  // State for "Alle 5 standard Arbeitspositionen anwählen" checkbox
  const [selectAllStandard, setSelectAllStandard] = useState(false);
  
  // Additional fields state
  const [gesaendetAnWerkstatt, setGesaendetAnWerkstatt] = useState('');
  const [notes, setNotes] = useState('');
  
  // Kostenvoranschlag State
  const [kostenvoranschlagChecked, setKostenvoranschlagChecked] = useState(false);
  const [kostenvoranschlagAmount, setKostenvoranschlagAmount] = useState('');

  // Unrepariert zurück: kostenlos ohne Porto
  const [unrepariertKostenlos, setUnrepariertKostenlos] = useState(false);
  // Manuelle Zusatzpositionen (max 3) zwischen nEARcom und Arbeitszeit
  const [customArbeiten, setCustomArbeiten] = useState([]);
  // PDF layout version: 1 = alt (Sendedatum), 2+ = neu (Auftrag von)
  const [pdfVersion, setPdfVersion] = useState(PDF_VERSION_CURRENT);
  // Länder aus Einstellungen (Fallback: COUNTRY_OPTIONS)
  const [countryOptions, setCountryOptions] = useState(COUNTRY_OPTIONS);
  // Fixpreise: Settings nur für NEUE KVs; Snapshot am Auftrag schützt alte
  const [fixedPriceSettings, setFixedPriceSettings] = useState(null);
  const [fixedPrices, setFixedPrices] = useState(() => emptyPriceMap(LEGACY_FIXED_PRICES));
  const [hasPriceSnapshot, setHasPriceSnapshot] = useState(false);
  const [editingFixedKey, setEditingFixedKey] = useState(null);
  const [editingFixedDraft, setEditingFixedDraft] = useState('');
  const [savingFixedPrice, setSavingFixedPrice] = useState(false);

  // Add New Akustiker Modal State
  const [showAddAkustikerModal, setShowAddAkustikerModal] = useState(false);
  const [newAkustiker, setNewAkustiker] = useState({
    branch: '',
    company: '',
    street: '',
    location: '',
    country: 'DE',
    contact_person: '',
    email: '',
    invoice_email: '',
    billing_street: '',
    billing_location: '',
    billing_country: '',
    ust_id: ''
  });

  // Edit Repair Order State
  const [isEditing, setIsEditing] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState(null);
  
  // Success Modal State
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  


  // Logic for disabling all fields if not 'Keine angabe' or 'Reparatur laut KV durchführen' or 'Kostenpflichtige Reparatur'
  const isDisabled = (freigabe !== 'Keine angabe' && freigabe !== 'Reparatur laut KV durchführen' && freigabe !== 'Kostenpflichtige Reparatur') || kulanz;
  const hideFields = isDisabled;

  // Load customers when component mounts
  useEffect(() => {
    loadCustomers();
  }, []);

  // Load country defaults + Fixpreis-Settings (Settings nur Defaults für neue Aufträge)
  useEffect(() => {
    const loadCountryAndPriceSettings = async () => {
      try {
        const [{ data, error }, prices] = await Promise.all([
          supabase
            .from('country_settings')
            .select('*')
            .eq('active', true)
            .order('sort_order', { ascending: true }),
          loadFixedPriceSettings()
        ]);
        if (error) throw error;
        if (data && data.length > 0) {
          setCountryOptions(data.map((c) => ({
            key: c.country_code,
            label: c.country_label,
            arbeitszeit: parseFloat(c.arbeitszeit) || 0,
            porto: parseFloat(c.porto) || 0,
            tax_rate: parseFloat(c.tax_rate) || 0
          })));
        }
        setFixedPriceSettings(prices);
      } catch (err) {
        console.warn('country_settings/fixed_prices nicht ladbar, nutze Fallback:', err.message);
      }
    };
    loadCountryAndPriceSettings();
  }, []);

  // Nur NEUE Aufträge: Settings/Land → Fixpreise. Bestehende (edit) nie überschreiben.
  useEffect(() => {
    if (isEditing || isDuplicating || editingOrderId) return;
    if (!fixedPriceSettings) return;
    setFixedPrices(resolveSettingsPrices(fixedPriceSettings, country || 'DE'));
    setHasPriceSnapshot(true);
  }, [country, fixedPriceSettings, isEditing, isDuplicating, editingOrderId]);

  // Reset handler
  const handleReset = () => {
    setArbeiten({});
    setArbeitenManual({});
    // Reset repair order details
    setKommission('');
    setHersteller('');
    setGeraetetyp('');
    setSeriennummer('');
    setSeriennummerHint(null);
    setWerkstatteingang('');
    setZubehoer('');
    setKvDate('');
    setPerMethod('Fax');
    setWerkstattNotiz('');
    setWerkstattDate('');
    setWerkstattausgang('');
    setManualFehler1('');
    setManualFehler2('');
    setManualFehler3('');
    setManualFehlerChecked1(false);
    setManualFehlerChecked2(false);
    setManualFehlerChecked3(false);
          setFreigabe('Keine angabe');
    setKvMethod('keine Angabe');
    setKvFreigabeDate('');
    setFehler({});
    setKulanz(false);
    setReklamationDate('');
    setGarantieDate('');
    setKulanzPorto('ja');
    setManualPorto('');
    setIdoHdo('IDO');
    setAustriaArbeitszeit('26');
    setSelectAllStandard(false);
    setGesaendetAnWerkstatt('');
    setNotes('');
    
    // Reset Kostenvoranschlag
    setKostenvoranschlagChecked(false);
    setKostenvoranschlagAmount('');
    setUnrepariertKostenlos(false);
    setCustomArbeiten([]);
    setPdfVersion(PDF_VERSION_CURRENT);
    setEditingFixedKey(null);
    setEditingFixedDraft('');
    const resetCountry = 'DE';
    setCountry(resetCountry);
    if (fixedPriceSettings) {
      setFixedPrices(resolveSettingsPrices(fixedPriceSettings, resetCountry));
      setHasPriceSnapshot(true);
    } else {
      setFixedPrices(emptyPriceMap(LEGACY_FIXED_PRICES));
      setHasPriceSnapshot(false);
    }
    
    // Reset editing state
    setIsEditing(false);
    setIsDuplicating(false);
    setEditingOrderId(null);
    setSelectedCustomer(null);
    setSelectedCompany(null);
    setCustomerSearch('');
  };

  const navigateToRepairList = () => navigate('/erstellte-reperaturauftrage');

  // Populate form fields from loaded repair order
  const applyOrderToForm = (order) => {
    setSelectedCustomer(order.customers);
    setSelectedCompany(order.customers.company);

    setKommission(order.kommission || '');
    setHersteller(order.hersteller || '');
    setGeraetetyp(order.geraetetyp || '');
    setSeriennummer(order.seriennummer || '');
    setWerkstatteingang(order.werkstatteingang || '');
    setZubehoer(order.zubehoer || '');
    setKvDate(order.kv_date || '');
    setPerMethod(order.per_method || 'Fax');
    setWerkstattNotiz(order.werkstatt_notiz || '');
    setWerkstattDate(order.werkstatt_date || '');
    setWerkstattausgang(order.werkstattausgang || '');
    setGesaendetAnWerkstatt(order.gesendet_an_werkstatt || '');
    setNotes(order.notes || '');

    if (order.fehlerangaben) {
      const fehlerData = order.fehlerangaben;
      setManualFehler1(fehlerData.manual1?.text || '');
      setManualFehler2(fehlerData.manual2?.text || '');
      setManualFehler3(fehlerData.manual3?.text || '');
      setManualFehlerChecked1(fehlerData.manual1?.checked || false);
      setManualFehlerChecked2(fehlerData.manual2?.checked || false);
      setManualFehlerChecked3(fehlerData.manual3?.checked || false);
    }

    setCountry(order.country || 'DE');
    setFreigabe(order.freigabe || 'Keine angabe');
    setKvMethod(order.kv_method || 'keine Angabe');
    setKvFreigabeDate(order.kv_date_freigabe || '');
    setKulanz(order.kulanz || false);
    setReklamationDate(order.reklamation_date || '');
    setGarantieDate(order.garantie_date || '');
    setKulanzPorto(order.kulanz_porto || 'ja');
    setManualPorto(order.manual_porto || '');
    setIdoHdo(order.ido_hdo || 'IDO');
    setAustriaArbeitszeit(order.austria_arbeitszeit || '26');

    setKostenvoranschlagChecked(order.kostenvoranschlag_checked || false);
    setKostenvoranschlagAmount(order.kostenvoranschlag_amount || '');
    setUnrepariertKostenlos(!!order.unrepariert_kostenlos);
    setPdfVersion(order.pdf_version != null ? order.pdf_version : 1);

    // Snapshot am Auftrag → sonst LEGACY (Settings greifen hier bewusst NICHT)
    const snap = order.fixed_prices;
    const hasSnap = snap && typeof snap === 'object' && Object.keys(snap).length > 0;
    setFixedPrices(pricesForOrder(order, { forNewOrder: false }));
    setHasPriceSnapshot(!!hasSnap);
    setEditingFixedKey(null);
    setEditingFixedDraft('');

    if (order['ausgeführte_arbeiten']) {
      const arbeitenData = order['ausgeführte_arbeiten'];
      const newArbeiten = {};
      const newArbeitenManual = {};

      Object.keys(arbeitenData).forEach((key) => {
        if (key === '_custom') {
          setCustomArbeiten(Array.isArray(arbeitenData[key]) ? arbeitenData[key].slice(0, MAX_CUSTOM_ARBEITEN) : []);
          return;
        }
        if (arbeitenData[key] && arbeitenData[key].checked) {
          newArbeiten[key] = true;
          if (arbeitenData[key].input) {
            newArbeitenManual[key] = arbeitenData[key].input;
          }
        }
      });

      if (!arbeitenData._custom) setCustomArbeiten([]);

      setArbeiten(newArbeiten);
      setArbeitenManual(newArbeitenManual);

      const standardServices = ['fehlerdiagnose', 'reinigung', 'kleinmaterial', 'arbeitszeit', 'endkontrolle'];
      const allStandardSelected = standardServices.every((service) => newArbeiten[service] === true);
      setSelectAllStandard(allStandardSelected);
    } else {
      setSelectAllStandard(false);
      setCustomArbeiten([]);
    }

    if (order.fehlerangaben) {
      const fehlerData = order.fehlerangaben;
      const newFehler = {};

      Object.keys(fehlerData).forEach((key) => {
        if (key !== 'manual1' && key !== 'manual2' && key !== 'manual3' && fehlerData[key]) {
          newFehler[key] = true;
        }
      });

      setFehler(newFehler);
    }
  };

  const fetchRepairOrderForForm = async (orderId) => {
    const { data, error } = await supabase
      .from('repair_orders')
      .select(`
        *,
        customers (
          id,
          company,
          branch,
          street,
          location,
          country,
          email,
          invoice_email
        )
      `)
      .eq('id', orderId)
      .single();

    if (error) throw error;
    return data;
  };

  // Load repair order data for editing
  const loadRepairOrderForEdit = async (orderId) => {
    try {
      const order = await fetchRepairOrderForForm(orderId);
      applyOrderToForm(order);
      setIsDuplicating(false);
      setIsEditing(true);
      setEditingOrderId(orderId);
    } catch (error) {
      console.error('Error loading repair order for edit:', error);
      alert('Fehler beim Laden des Reparaturauftrags');
    }
  };

  // Duplicate repair order (Doppelversorgung) — copy data, new KV
  const loadRepairOrderForDuplicate = async (orderId) => {
    try {
      const order = await fetchRepairOrderForForm(orderId);
      applyOrderToForm(order);

      setKommission('');
      setWerkstatteingang('');
      setWerkstattausgang('');
      setGesaendetAnWerkstatt('');
      setKvDate('');
      setKvFreigabeDate('');
      setReklamationDate('');
      setGarantieDate('');
      setWerkstattDate('');

      // Neue KV → aktuelle Settings-Preise (nicht Snapshot vom alten Auftrag)
      const dupCountry = order.country || 'DE';
      if (fixedPriceSettings) {
        setFixedPrices(resolveSettingsPrices(fixedPriceSettings, dupCountry));
      } else {
        setFixedPrices(emptyPriceMap(LEGACY_FIXED_PRICES));
      }
      setHasPriceSnapshot(true);

      setIsDuplicating(true);
      setIsEditing(false);
      setEditingOrderId(null);
      setHasUnsavedChanges(true);
    } catch (error) {
      console.error('Error loading repair order for duplicate:', error);
      alert('Fehler beim Duplizieren des Reparaturauftrags');
    }
  };

  // Check if we're editing on route change
  useEffect(() => {
    if (location.pathname === '/reperaturauftrag') {
      const urlParams = new URLSearchParams(location.search);
      const editId = urlParams.get('edit');
      const duplicateId = urlParams.get('duplicate');

      if (editId) {
        loadRepairOrderForEdit(editId);
      } else if (duplicateId) {
        loadRepairOrderForDuplicate(duplicateId);
      } else {
        handleReset();
      }
    }
  }, [location.pathname, location.search]);

  // Handlers
  const handleCountry = (e) => setCountry(e.target.value);
  const handleFreigabe = (val) => {
    setFreigabe(val);
    if (val !== 'Unrepariert zurückschicken') {
      setUnrepariertKostenlos(false);
    }
    // If switching from Garantie/Reklamation to Keine angabe, recalculate prices
    if ((freigabe === 'Garantie' || freigabe === 'Reklamation') && val === 'Keine angabe') {
      // The net calculation will automatically recalculate when the component re-renders
      // because the freigabe state change triggers a re-render
    }
  };
  const handleFehler = (key) => setFehler((prev) => ({ ...prev, [key]: !prev[key] }));
  const handleArbeiten = (key) => {
    setArbeiten((prev) => {
      const newValue = !prev[key];
      const newArbeiten = { ...prev, [key]: newValue };
      
      // Check if this is one of the 5 standard services and it's being unchecked
      const standardServices = ['fehlerdiagnose', 'reinigung', 'kleinmaterial', 'arbeitszeit', 'endkontrolle'];
      if (standardServices.includes(key) && !newValue) {
        // If any standard service is unchecked, uncheck the "alle 5 standard" checkbox
        setSelectAllStandard(false);
      }
      
      return newArbeiten;
    });
  };
  const handleArbeitenManual = (key, value) => {
    value = value.replace(/[^0-9,]/g, '');
    value = value.replace(/(,.*),/g, '$1');
    setArbeitenManual((prev) => ({ ...prev, [key]: value }));
  };
  const handleKulanz = (checked) => {
    setKulanz(checked);
    if (!checked) setKulanzPorto('ja');
  };
  
  // Reset Austria option if country changes from AT to something else
  useEffect(() => {
    if (kulanzPorto === 'austria' && country !== 'AT') {
      setKulanzPorto('ja');
    }
  }, [country, kulanzPorto]);
  const handleKulanzPorto = (val) => setKulanzPorto(val);
  const handleReklamationDate = (e) => setReklamationDate(e.target.value);
  const handleWerkstattDate = (e) => setWerkstattDate(e.target.value);
  
  // Add New Akustiker handler
  const handleAddAkustiker = async () => {
    try {
      if (!newAkustiker.billing_country) {
        alert('Rechnungsland fehlt.\n\nBitte unter Rechnungsadresse das Land (Deutschland oder Österreich) auswählen — keine automatische Annahme.');
        return;
      }
      if (newAkustiker.billing_country === 'AT' && !String(newAkustiker.ust_id || '').trim()) {
        alert('Für Österreich bitte eine USt-ID-Nr. angeben.');
        return;
      }

      // Check for duplicate (exact match: name + branch + street)
      const isDuplicate = customers.some(customer => 
        customer.company === newAkustiker.company &&
        customer.branch === newAkustiker.branch &&
        customer.street === newAkustiker.street
      );
      
      if (isDuplicate) {
        alert('Dieser Akustiker befindet sich bereits in der Datenbank');
        return;
      }
      
      // Add to Supabase
      const insertData = {
        branch: newAkustiker.branch,
        company: newAkustiker.company,
        street: newAkustiker.street,
        location: newAkustiker.location,
        country: newAkustiker.country === 'DE' ? 'Deutschland' : 'Österreich',
        contact_person: newAkustiker.contact_person || '',
        email: newAkustiker.email || null,
        invoice_email: newAkustiker.invoice_email || null,
        billing_street: newAkustiker.billing_street || null,
        billing_location: newAkustiker.billing_location || null,
        billing_country: newAkustiker.billing_country === 'DE' ? 'Deutschland' : 'Österreich',
        ust_id: newAkustiker.ust_id || null,
        archived: false
      };
      
      const { data, error } = await supabase
        .from('customers')
        .insert([insertData]);
      
      if (error) throw error;
      
      // Refresh customers list
      await loadCustomers();
      
      // Reset form and close modal
      setNewAkustiker({
        branch: '',
        company: '',
        street: '',
        location: '',
        country: 'DE',
        contact_person: '',
        email: '',
        invoice_email: '',
        billing_street: '',
        billing_location: '',
        billing_country: '',
        ust_id: ''
      });
      setShowAddAkustikerModal(false);
      
      alert('Akustiker erfolgreich angelegt!');
      
    } catch (error) {
      console.error('Error adding akustiker:', error);
      alert('Fehler beim Anlegen des Akustikers: ' + error.message);
    }
  };

  // Auto-save state
  const [autoSaveTimeout, setAutoSaveTimeout] = useState(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [isSavingRepairOrder, setIsSavingRepairOrder] = useState(false);

  const clearRepairOrderAutoSaveTimer = () => {
    if (autoSaveTimeout) {
      clearTimeout(autoSaveTimeout);
      setAutoSaveTimeout(null);
    }
  };

  // Auto-save: only update existing orders (never insert — that caused duplicate Reparaturaufträge)
  const handleAutoSave = async () => {
    if (!selectedCustomer || isAutoSaving || isSavingRepairOrder) return;
    if (!isEditing || !editingOrderId) return;
    
    try {
      setIsAutoSaving(true);
      
      // Build JSON payloads matching DB columns
      const fehlerPayload = {
        ...fehler,
        manual1: { checked: !!manualFehlerChecked1, text: manualFehler1 || '' },
        manual2: { checked: !!manualFehlerChecked2, text: manualFehler2 || '' },
        manual3: { checked: !!manualFehlerChecked3, text: manualFehler3 || '' }
      };

      const arbeitenPayload = ARBEITEN.reduce((acc, a) => {
        const checked = !!arbeiten[a.key];
        const input = arbeitenManual[a.key] || '';
        acc[a.key] = { checked, input };
        return acc;
      }, {});
      arbeitenPayload._custom = customArbeiten.slice(0, MAX_CUSTOM_ARBEITEN);

      // Prepare repair order data (align to Supabase table columns)
      const repairOrderData = {
        customer_id: selectedCustomer.id,
        kommission: kommission || null,
        hersteller: hersteller || null,
        geraetetyp: geraetetyp || null,
        seriennummer: seriennummer || null,
        werkstatteingang: werkstatteingang || null,
        zubehoer: zubehoer || null,
        kv_date: kvDate || null,
        per_method: perMethod || null,
        werkstatt_notiz: werkstattNotiz || null,
        werkstatt_date: werkstattDate || null,
        werkstattausgang: werkstattausgang || null,
        gesendet_an_werkstatt: gesaendetAnWerkstatt || null,
        notes: notes || null,
        fehlerangaben: fehlerPayload,
        ['ausgeführte_arbeiten']: arbeitenPayload,
        kostenvoranschlag_checked: kostenvoranschlagChecked || false,
        kostenvoranschlag_amount: kostenvoranschlagAmount || null,
        nettopreis: Number.isFinite(net) ? parseFloat(net.toFixed(2)) : null,
        porto: Number.isFinite(porto) ? parseFloat(porto.toFixed(2)) : null,
        freigabe: freigabe || 'Keine angabe',
        kv_method: kvMethod || 'keine Angabe',
        kv_date_freigabe: kvFreigabeDate || null,
        kulanz: kulanz || false,
        reklamation_date: reklamationDate || null,
        garantie_date: garantieDate || null,
        kulanz_porto: kulanzPorto || 'ja',
        manual_porto: manualPorto || '',
        ido_hdo: idoHdo || 'IDO',
        austria_arbeitszeit: austriaArbeitszeit || '26',
        country: country || 'DE',
        unrepariert_kostenlos: freigabe === 'Unrepariert zurückschicken' ? !!unrepariertKostenlos : false,
        pdf_version: isEditing ? (pdfVersion || 1) : PDF_VERSION_CURRENT,
        // Snapshot nur wenn vorhanden/neu — alte KVs ohne Snapshot bleiben ohne fixed_prices
        ...(hasPriceSnapshot ? { fixed_prices: normalizePriceMap(fixedPrices) } : {})
      };

      const { data: currentOrder } = await supabase
        .from('repair_orders')
        .select('version')
        .eq('id', editingOrderId)
        .single();

      const { error } = await supabase
        .from('repair_orders')
        .update({
          ...repairOrderData,
          version: (currentOrder?.version || 0) + 1,
          updated_at: new Date().toISOString()
        })
        .eq('id', editingOrderId);

      if (error) throw error;
      
      setHasUnsavedChanges(false);
      console.log('Auto-save completed successfully');
      
    } catch (error) {
      console.error('Error during auto-save:', error);
    } finally {
      setIsAutoSaving(false);
    }
  };

  // Set up auto-save timer (edit mode only — new orders must use Speichern once)
  useEffect(() => {
    if (hasUnsavedChanges && selectedCustomer && isEditing && editingOrderId) {
      clearRepairOrderAutoSaveTimer();
      
      const timeout = setTimeout(() => {
        handleAutoSave();
      }, 30000);
      
      setAutoSaveTimeout(timeout);
      
      return () => clearTimeout(timeout);
    }
    clearRepairOrderAutoSaveTimer();
  }, [hasUnsavedChanges, selectedCustomer, isEditing, editingOrderId]);

  // Track form changes
  useEffect(() => {
    setHasUnsavedChanges(true);
  }, [
    selectedCustomer, kommission, hersteller, geraetetyp, seriennummer, 
    werkstatteingang, zubehoer, kvDate, perMethod, werkstattNotiz, 
    werkstattDate, werkstattausgang, gesaendetAnWerkstatt, notes, 
    fehler, manualFehlerChecked1, manualFehler1, manualFehlerChecked2, 
    manualFehler2, manualFehlerChecked3, manualFehler3, arbeiten, 
    arbeitenManual, kostenvoranschlagChecked, kostenvoranschlagAmount, 
    freigabe, kvMethod, kvFreigabeDate, kulanz, 
    reklamationDate, garantieDate, kulanzPorto, manualPorto, 
    idoHdo, austriaArbeitszeit, country, unrepariertKostenlos, customArbeiten
  ]);

  // Browser warning for unsaved changes
  useUnsavedChangesWarning(hasUnsavedChanges);

  // Seriennummer bereits vorhanden? → Garantie-Hinweis
  useEffect(() => {
    const sn = String(seriennummer || '').trim();
    if (sn.length < 4) {
      setSeriennummerHint(null);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        let query = supabase
          .from('repair_orders')
          .select('id, seriennummer, werkstatteingang, created_at, kommission')
          .ilike('seriennummer', sn)
          .eq('archived', false)
          .order('werkstatteingang', { ascending: false, nullsFirst: false })
          .limit(5);
        if (editingOrderId) query = query.neq('id', editingOrderId);
        const { data, error } = await query;
        if (cancelled) return;
        if (error) {
          console.warn('[seriennummer check]', error.message);
          return;
        }
        const hit = (data || []).find(
          (row) => String(row.seriennummer || '').trim().toLowerCase() === sn.toLowerCase()
        );
        if (!hit) {
          setSeriennummerHint(null);
          return;
        }
        const eingangRaw = hit.werkstatteingang || hit.created_at;
        const eingangDate = eingangRaw ? new Date(eingangRaw) : null;
        const eingangLabel = eingangDate && !Number.isNaN(eingangDate.getTime())
          ? eingangDate.toLocaleDateString('de-DE')
          : 'unbekannt';
        const sixMonthsMs = 182 * 24 * 60 * 60 * 1000;
        const inGarantie = eingangDate && !Number.isNaN(eingangDate.getTime())
          ? (Date.now() - eingangDate.getTime()) < sixMonthsMs
          : false;
        const message = inGarantie
          ? `Seriennummer vorhanden und noch in der Garantie (${eingangLabel})`
          : `Seriennummer vorhanden, aber außerhalb Garantie (${eingangLabel})`;
        setSeriennummerHint({ inGarantie, message, eingangLabel });
      } catch (e) {
        if (!cancelled) console.warn('[seriennummer check]', e);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [seriennummer, editingOrderId]);

  // Save Repair Order handler
  const handleSaveRepairOrder = async () => {
    if (isSavingRepairOrder || isAutoSaving) return;

    try {
      // Validate that a customer is selected
      if (!selectedCustomer) {
        alert('Bitte wählen Sie zuerst einen Kunden aus.');
        return;
      }

      clearRepairOrderAutoSaveTimer();
      setIsSavingRepairOrder(true);

      // Build JSON payloads matching DB columns
      const fehlerPayload = {
        ...fehler,
        manual1: { checked: !!manualFehlerChecked1, text: manualFehler1 || '' },
        manual2: { checked: !!manualFehlerChecked2, text: manualFehler2 || '' },
        manual3: { checked: !!manualFehlerChecked3, text: manualFehler3 || '' }
      };

      const arbeitenPayload = ARBEITEN.reduce((acc, a) => {
        const checked = !!arbeiten[a.key];
        const input = arbeitenManual[a.key] || '';
        acc[a.key] = { checked, input };
        return acc;
      }, {});
      arbeitenPayload._custom = customArbeiten.slice(0, MAX_CUSTOM_ARBEITEN);

      // Prepare repair order data (align to Supabase table columns)
      const repairOrderData = {
        customer_id: selectedCustomer.id,
        kommission: kommission || null,
        hersteller: hersteller || null,
        geraetetyp: geraetetyp || null,
        seriennummer: seriennummer || null,
        werkstatteingang: werkstatteingang || null,
        zubehoer: zubehoer || null,
        kv_date: kvDate || null,
        per_method: perMethod || null,
        werkstatt_notiz: werkstattNotiz || null,
        werkstatt_date: werkstattDate || null,
        werkstattausgang: werkstattausgang || null,
        gesendet_an_werkstatt: gesaendetAnWerkstatt || null,
        notes: notes || null,
        fehlerangaben: fehlerPayload,
        ['ausgeführte_arbeiten']: arbeitenPayload,
        kostenvoranschlag_checked: kostenvoranschlagChecked || false,
        kostenvoranschlag_amount: kostenvoranschlagAmount || null,
        nettopreis: Number.isFinite(net) ? parseFloat(net.toFixed(2)) : null,
        porto: Number.isFinite(porto) ? parseFloat(porto.toFixed(2)) : null,
        // Add all the missing fields that were not being saved
        freigabe: freigabe || 'Keine angabe',
        kv_method: kvMethod || 'keine Angabe',
        kv_date_freigabe: kvFreigabeDate || null,
        kulanz: kulanz || false,
        reklamation_date: reklamationDate || null,
        garantie_date: garantieDate || null,
        kulanz_porto: kulanzPorto || 'ja',
        manual_porto: manualPorto || '',
        ido_hdo: idoHdo || 'IDO',
        austria_arbeitszeit: austriaArbeitszeit || '26',
        country: country || 'DE',
        unrepariert_kostenlos: freigabe === 'Unrepariert zurückschicken' ? !!unrepariertKostenlos : false,
        pdf_version: isEditing ? (pdfVersion || 1) : PDF_VERSION_CURRENT,
        // Neue Aufträge immer mit Snapshot; bestehende nur wenn bereits Snapshot / Pencil
        ...((!isEditing || hasPriceSnapshot) ? { fixed_prices: normalizePriceMap(fixedPrices) } : {})
      };

      // Add version tracking and timestamp for updates
      if (isEditing && editingOrderId) {
        // Get current order data for version tracking
        const { data: currentOrder } = await supabase
          .from('repair_orders')
          .select('version')
          .eq('id', editingOrderId)
          .single();
        
        repairOrderData.version = (currentOrder?.version || 0) + 1;
        // Explicitly set updated_at to current timestamp
        repairOrderData.updated_at = new Date().toISOString();
      }

      let result;
      
      if (isEditing && editingOrderId) {
        // Update existing repair order
        const { data, error } = await supabase
          .from('repair_orders')
          .update(repairOrderData)
          .eq('id', editingOrderId);

        if (error) throw error;
        result = data;
        setSuccessMessage('Reparaturauftrag erfolgreich aktualisiert!');
        setShowSuccessModal(true);
      } else {
        // Create new repair order
        const { data, error } = await supabase
          .from('repair_orders')
          .insert([repairOrderData]);

        if (error) throw error;
        result = data;
        setSuccessMessage('Reparaturauftrag erfolgreich gespeichert!');
        setShowSuccessModal(true);
      }
      
      // Clear unsaved changes flag
      setHasUnsavedChanges(false);
      
      // Reset form after successful save/update
      handleReset();
      
      // Navigate back to repair orders overview after save (both new and edit)
      navigateToRepairList();
      
    } catch (error) {
      console.error('Error saving repair order:', error);
      alert('Fehler beim Speichern des Reparaturauftrags');
    } finally {
      setIsSavingRepairOrder(false);
    }
  };
  
  // Manual Fehlerangaben handlers
  const handleManualFehler1 = (checked) => setManualFehlerChecked1(checked);
  const handleManualFehler2 = (checked) => setManualFehlerChecked2(checked);
  const handleManualFehler3 = (checked) => setManualFehlerChecked3(checked);
  
  // IDO/HDO handler
  const handleIdoHdo = (val) => setIdoHdo(val);
  
  // Handler for "Alle 5 standard Arbeitspositionen anwählen"
  const handleSelectAllStandard = (checked) => {
    setSelectAllStandard(checked);
    
    const standardServices = ['fehlerdiagnose', 'reinigung', 'kleinmaterial', 'arbeitszeit', 'endkontrolle'];
    const newArbeiten = { ...arbeiten };
    
    standardServices.forEach(service => {
      newArbeiten[service] = checked; // Set to checked (true) or unchecked (false)
    });
    
    setArbeiten(newArbeiten);
  };

  // Customer handlers
  const handleCustomerSelect = (customer) => {
    setSelectedCustomer(customer);
    setShowBranchDropdown(false);
  };

  const handleCompanySelect = (company) => {
    setSelectedCompany(company);
    setSelectedCustomer(null);
    setShowCompanyDropdown(false);
    
    // Check if search term matches a specific branch or street
    const searchTerm = customerSearch.toLowerCase().trim();
    const companyBranches = groupedCustomers[company]?.branches || [];
    
    // Find the specific branch that matches the search
    const matchingBranch = companyBranches.find(branch => 
      branch.branch.toLowerCase().includes(searchTerm) ||
      branch.street.toLowerCase().includes(searchTerm) ||
      branch.location.toLowerCase().includes(searchTerm)
    );
    
    if (matchingBranch) {
      // Auto-select the matching branch
      handleCustomerSelect(matchingBranch);
    } else {
      // Show branch dropdown if no specific match
      setShowBranchDropdown(true);
    }
  };

  // Group customers by company (active only — archived excluded from repair orders)
  const activeCustomers = customers.filter(customer => !customer.archived);
  const groupedCustomers = activeCustomers.reduce((acc, customer) => {
    const companyKey = customer.company;
    if (!acc[companyKey]) {
      acc[companyKey] = {
        company: customer.company,
        branches: []
      };
    }
    acc[companyKey].branches.push(customer);
    return acc;
  }, {});

  // Get companies for dropdown
  const companies = Object.values(groupedCustomers).map(group => ({
    name: group.company,
    branchCount: group.branches.length
  }));

  // Filter companies based on search (including street and branch names)
  const filteredCompanies = companies.filter(company => {
    if (!customerSearch.trim()) return true;
    
    const searchTerm = customerSearch.toLowerCase().trim();
    
    // Check if search term matches company name
    if (company.name.toLowerCase().includes(searchTerm)) return true;
    
    // Check if search term matches any branch name or street
    const companyBranches = groupedCustomers[company.name]?.branches || [];
    return companyBranches.some(branch => 
      branch.branch.toLowerCase().includes(searchTerm) ||
      branch.street.toLowerCase().includes(searchTerm) ||
      branch.location.toLowerCase().includes(searchTerm)
    );
  });

  // Get branches for selected company
  const selectedCompanyBranches = selectedCompany ? groupedCustomers[selectedCompany]?.branches || [] : [];

  const filteredCustomers = activeCustomers.filter(customer => {
    if (!customerSearch.trim()) return false;
    
    const searchTerm = customerSearch.toLowerCase().trim();
    
    // Check if any field contains the search term (partial matching)
    const searchableFields = [
      customer.company || '',
      customer.branch || '',
      customer.location || '',
      customer.street || '',
      customer.country || '',
      customer.contact_person || ''
    ].map(field => field.toLowerCase());
    
    // Check if search term is contained in any field
    return searchableFields.some(field => field.includes(searchTerm));
  }).sort((a, b) => {
    // Sort alphabetically by company name
    const companyA = a.company?.toLowerCase() || '';
    const companyB = b.company?.toLowerCase() || '';
    return companyA.localeCompare(companyB);
  });

  // Load customers from Supabase
  const loadCustomers = async () => {
    try {
      console.log('Loading customers from Supabase...');
      console.log('Supabase client:', supabase);
      
      const { data, error } = await supabase.from('customers').select('*');
      console.log('Supabase response:', { data, error });
      
      if (error) {
        console.error('Supabase error:', error);
        throw error;
      }
      
      if (data && data.length > 0) {
        console.log(`Successfully loaded ${data.length} customers from Supabase`);
        console.log('First customer:', data[0]);
        setCustomers(data);
        console.log('Customers state set to:', data);
      } else {
        console.log('No customers found in Supabase');
        setCustomers([]);
      }
    } catch (error) {
      console.error('Error loading customers:', error);
      setCustomers([]);
    }
  };

  // Click outside handler for dropdowns
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (!event.target.closest('.customer-dropdown')) {
        setShowCompanyDropdown(false);
        setShowBranchDropdown(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Login via Supabase Auth (gleiche Benutzer/Passwörter wie bisher)
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const email = toAuthEmail(loginEmail);
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password: loginPassword
      });
      if (error || !data?.session?.user) {
        setLoginError('Ungültige Anmeldedaten');
        return;
      }
      const role = roleFromSessionUser(data.user);
      setIsLoggedIn(true);
      setUserRole(role);
      setStoredRole(role);
      try { localStorage.setItem('isLoggedIn', 'true'); } catch (_) { /* ignore */ }
    } catch (err) {
      console.error('Login error:', err);
      setLoginError('Anmeldung fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setLoginBusy(false);
    }
  };

  // Logout — beendet Supabase-Session (API-Zugriff fällt weg)
  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.error('Logout error:', err);
    }
    setIsLoggedIn(false);
    setUserRole('mitarbeiter');
    try { localStorage.removeItem('isLoggedIn'); } catch (_) { /* ignore */ }
    clearStoredRole();
    setLoginEmail('');
    setLoginPassword('');
  };

  // Mitarbeiter: Rechnungsseiten umleiten — Session bleibt eingeloggt
  useEffect(() => {
    if (!isLoggedIn) return;
    if (canAccessInvoices(userRole)) return;
    const p = location.pathname;
    if (p.startsWith('/erstellte-rechnungen') || p.startsWith('/rechnung-erstellen') || p.startsWith('/rechnung-bearbeiten') || p.startsWith('/finanzen') || p.startsWith('/emails') || p === '/postfach/info') {
      navigate('/', { replace: true });
    }
  }, [isLoggedIn, userRole, location.pathname, navigate]);

  // Session-Check läuft noch
  if (!authReady) {
    return (
      <div style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'linear-gradient(135deg, #1d426a 0%, #2a5a8a 100%)',
        color: '#fff',
        fontFamily: 'Segoe UI, system-ui, sans-serif'
      }}>
        Sitzung wird geprüft…
      </div>
    );
  }

  // If not logged in, show login form
  if (!isLoggedIn) {
    return (
      <div style={{ 
        minHeight: '100vh', 
        background: 'linear-gradient(135deg, #1d426a 0%, #2a5a8a 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}>
        <div style={{
          background: 'white',
          borderRadius: '12px',
          padding: '50px',
          boxShadow: '0 20px 40px rgba(0,0,0,0.1)',
          width: '100%',
          maxWidth: '450px',
          margin: '0 auto'
        }}>
          {/* Logo */}
          <div style={{ textAlign: 'center', marginBottom: '40px' }}>
            <img 
              src="/gretzinger-logo.svg" 
              alt="Gretzinger Logo" 
              style={{
                width: '140px',
                height: 'auto',
                margin: '0 auto 20px auto'
              }}
            />
            <div style={{
              fontSize: '24px',
              fontWeight: '600',
              color: '#1d426a',
              marginBottom: '8px'
            }}>
              GRETZINGER
            </div>
            <div style={{
              fontSize: '16px',
              color: '#666'
            }}>
              Hörgeräteservice
            </div>
          </div>

          {/* Login Form */}
          <form onSubmit={handleLogin}>
            <div style={{ marginBottom: '20px' }}>
              <label style={{
                display: 'block',
                marginBottom: '8px',
                color: '#333',
                fontWeight: '500'
              }}>
                Benutzer / E-Mail
              </label>
              <input
                type="text"
                autoComplete="username"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                style={{
                  width: '100%',
                  padding: '12px 16px',
                  border: '2px solid #e1e5e9',
                  borderRadius: '8px',
                  fontSize: '16px',
                  transition: 'border-color 0.2s',
                  boxSizing: 'border-box'
                }}
                placeholder="Ihre E-Mail-Adresse"
                required
              />
            </div>

            <div style={{ marginBottom: '25px' }}>
              <label style={{
                display: 'block',
                marginBottom: '8px',
                color: '#333',
                fontWeight: '500'
              }}>
                Passwort
              </label>
              <input
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                style={{
                  width: '100%',
                  padding: '12px 16px',
                  border: '2px solid #e1e5e9',
                  borderRadius: '8px',
                  fontSize: '16px',
                  transition: 'border-color 0.2s',
                  boxSizing: 'border-box'
                }}
                placeholder="Ihr Passwort"
                required
              />
            </div>

            {loginError && (
              <div style={{
                color: '#dc3545',
                fontSize: '14px',
                marginBottom: '20px',
                textAlign: 'center'
              }}>
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loginBusy}
              style={{
                width: '100%',
                padding: '14px',
                background: loginBusy ? '#7a93ab' : '#1d426a',
                color: 'white',
                border: 'none',
                borderRadius: '8px',
                fontSize: '16px',
                fontWeight: '600',
                cursor: loginBusy ? 'wait' : 'pointer',
                transition: 'background-color 0.2s'
              }}
            >
              {loginBusy ? 'Anmelden…' : 'Anmelden'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Calculation — immer aus Snapshot/Legacy-Map (Settings nur wenn bereits in fixedPrices für neue KVs)
  const countryObj = countryOptions.find((c) => c.key === country) || COUNTRY_OPTIONS.find((c) => c.key === country);
  const arbeitenCatalog = buildArbeitenWithPrices(ARBEITEN, fixedPrices);
  const totals = computeRepairNetPorto({
    prices: fixedPrices,
    country,
    countryPortoDefault: countryObj ? countryObj.porto : 0,
    idoHdo,
    austriaArbeitszeit,
    freigabe,
    unrepariertKostenlos,
    kulanz,
    kulanzPorto,
    manualPorto,
    arbeiten,
    arbeitenManual,
    customArbeiten,
    arbeitenCatalog: ARBEITEN
  });
  const net = totals.net;
  const porto = totals.porto;
  const arbeitszeit = totals.arbeitszeit;

  const startFixedPriceEdit = (key) => {
    setEditingFixedKey(key);
    const v = fixedPrices?.[key];
    setEditingFixedDraft(v != null ? String(v).replace('.', ',') : '');
  };

  const cancelFixedPriceEdit = () => {
    setEditingFixedKey(null);
    setEditingFixedDraft('');
  };

  const commitFixedPriceEdit = async (key, rawValue) => {
    const n = parseFloat(String(rawValue).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) {
      alert('Bitte einen gültigen Preis eingeben.');
      return;
    }
    const prevPrices = fixedPrices;
    const nextPrices = normalizePriceMap({ ...fixedPrices, [key]: n });
    const nextTotals = computeRepairNetPorto({
      prices: nextPrices,
      country,
      countryPortoDefault: countryObj ? countryObj.porto : 0,
      idoHdo,
      austriaArbeitszeit,
      freigabe,
      unrepariertKostenlos,
      kulanz,
      kulanzPorto,
      manualPorto,
      arbeiten,
      arbeitenManual,
      customArbeiten,
      arbeitenCatalog: ARBEITEN
    });

    // Noch nicht gespeicherter Auftrag: nur lokal
    if (!isEditing || !editingOrderId) {
      setFixedPrices(nextPrices);
      setHasPriceSnapshot(true);
      cancelFixedPriceEdit();
      setHasUnsavedChanges(true);
      return;
    }

    try {
      setSavingFixedPrice(true);
      const link = await findInvoiceLinkForRepairOrder(editingOrderId);
      let updateInvoice = false;
      if (link) {
        const invLabel = link.invoices?.invoice_number || link.invoice_id;
        const ok = window.confirm(
          `Dieser Auftrag ist bereits verrechnet (Rechnung ${invLabel}).\n\n` +
          `OK = Preisänderung speichern und in der Rechnung ebenfalls durchführen\n` +
          `Abbrechen = keine Änderung`
        );
        if (!ok) {
          cancelFixedPriceEdit();
          return;
        }
        updateInvoice = true;
      }

      setFixedPrices(nextPrices);
      setHasPriceSnapshot(true);

      const { data: currentOrder } = await supabase
        .from('repair_orders')
        .select('version')
        .eq('id', editingOrderId)
        .single();

      const { error } = await supabase
        .from('repair_orders')
        .update({
          fixed_prices: nextPrices,
          nettopreis: nextTotals.net,
          porto: nextTotals.porto,
          version: (currentOrder?.version || 0) + 1,
          updated_at: new Date().toISOString()
        })
        .eq('id', editingOrderId);
      if (error) throw error;

      if (updateInvoice) {
        await updateInvoiceItemForRepairOrder({
          repairOrderId: editingOrderId,
          repairAmount: nextTotals.net,
          porto: nextTotals.porto
        });
      }

      cancelFixedPriceEdit();
      setHasUnsavedChanges(false);
    } catch (err) {
      console.error('Fixpreis speichern fehlgeschlagen:', err);
      setFixedPrices(prevPrices);
      alert('Fehler beim Speichern des Fixpreises: ' + (err.message || err));
    } finally {
      setSavingFixedPrice(false);
    }
  };

  const renderFixedPricePencil = (priceKey) => {
    if (editingFixedKey === priceKey) {
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 6 }}>
          <input
            type="text"
            inputMode="decimal"
            value={editingFixedDraft}
            onChange={(e) => setEditingFixedDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitFixedPriceEdit(priceKey, editingFixedDraft);
              if (e.key === 'Escape') cancelFixedPriceEdit();
            }}
            disabled={savingFixedPrice}
            style={{ width: 64, padding: '2px 4px', fontSize: 13, textAlign: 'right' }}
            autoFocus
          />
          <button
            type="button"
            disabled={savingFixedPrice}
            onClick={() => commitFixedPriceEdit(priceKey, editingFixedDraft)}
            style={{ fontSize: 12, padding: '2px 6px', cursor: 'pointer' }}
          >
            OK
          </button>
          <button
            type="button"
            disabled={savingFixedPrice}
            onClick={cancelFixedPriceEdit}
            style={{ fontSize: 12, padding: '2px 6px', cursor: 'pointer' }}
          >
            ×
          </button>
        </span>
      );
    }
    return (
      <button
        type="button"
        title="Fixpreis für diesen Auftrag ändern"
        onClick={() => startFixedPriceEdit(priceKey)}
        style={{
          marginLeft: 6,
          border: 'none',
          background: 'transparent',
          color: '#1d426a',
          cursor: 'pointer',
          padding: 2,
          display: 'inline-flex',
          alignItems: 'center'
        }}
      >
        <PencilIconSmall />
      </button>
    );
  };

//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------- PDF - Export ---------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------

  // PDF Export function
  const handlePdfExport = () => {
    generateRepairOrderPDF({
      selectedCustomer,
      kommission,
      hersteller,
      geraetetyp,
      seriennummer,
      werkstatteingang,
      zubehoer,
      kvDate,
      perMethod,
      werkstattNotiz,
      werkstattDate,
      werkstattausgang,
      kostenvoranschlagChecked,
      kostenvoranschlagAmount,
      freigabe,
      kvMethod,
      kvFreigabeDate,
      unrepariertKostenlos,
      garantieDate,
      reklamationDate,
      fehler,
      manualFehlerChecked1,
      manualFehler1,
      manualFehlerChecked2,
      manualFehler2,
      manualFehlerChecked3,
      manualFehler3,
      kulanz,
      kulanzPorto,
      manualPorto,
      country,
      arbeiten,
      arbeitenManual,
      customArbeiten,
      fixedPrices,
      arbeitenCatalog,
      arbeitszeit,
      net,
      porto,
      pdfVersion
    }, { filename: 'reparaturauftrag.pdf' });
  };
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------- Ende PDF-export ------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------
//--------------------------------------------------------------------------------------------------------------------------------------------------------------------




  // UI
  const boxStyle = {
    background: '#fff',
    border: '1px solid #e0e0e0',
    borderRadius: 8,
    padding: '1.2rem 1.5rem',
    marginBottom: 20,
    boxShadow: '0 1px 4px #0001',
  };

  return (
    <div
      className="App"
      style={{
        fontFamily: "'Segoe UI', system-ui, sans-serif",
        background: 'transparent',
        minHeight: '100vh'
      }}
    >
      {(() => {
        const appRoutes = (
      <Routes>
        <Route path="/" element={
          canAccessInvoices(userRole) ? <ModernHome /> : <ModernStaffHome navigate={navigate} />
        } />
        <Route path="/akustiker" element={<AkustikerPage customers={customers} setShowAddAkustikerModal={setShowAddAkustikerModal} showAddAkustikerModal={showAddAkustikerModal} newAkustiker={newAkustiker} setNewAkustiker={setNewAkustiker} handleAddAkustiker={handleAddAkustiker} navigate={navigate} loadCustomers={loadCustomers} />} />
        <Route path="/kontaktliste" element={<KontaktlistePage customers={customers} loadCustomers={loadCustomers} navigate={navigate} />} />
        <Route path="/email-vorlagen" element={<EmailsPage navigate={navigate} role={userRole} />} />
        <Route
          path="/postfach/:mailboxKey/einstellungen"
          element={<EmailsPage navigate={navigate} role={userRole} />}
        />
        <Route path="/emails" element={<EmailsPage navigate={navigate} role={userRole} />} />
        <Route path="/postfach" element={<PostfachPage navigate={navigate} role={userRole} />} />
        <Route path="/postfach/:mailboxKey" element={<PostfachPage navigate={navigate} role={userRole} />} />
        <Route path="/erstellte-reperaturauftrage" element={<ErstellteReperaturauftragePage userRole={userRole} />} />
        <Route path="/rechnung-erstellen" element={<RechnungErstellenPage />} />
        <Route path="/rechnung-bearbeiten/:id" element={<RechnungBearbeitenPage />} />
        <Route path="/erstellte-rechnungen" element={<ErstellteRechnungenPage />} />
        <Route path="/finanzen" element={<FinanzenPage />} />
        <Route path="/einstellungen" element={<EinstellungenPage navigate={navigate} />} />
        <Route path="/reperaturauftrag" element={
            <>
      <header style={{ display: 'flex', alignItems: 'center', padding: '2rem 1rem 1rem 1rem', borderBottom: '1px solid #eee' }}>
        <img src="https://oag-media.b-cdn.net/fa-gretzinger/gretzinger-logo.png" alt="Gretzinger Logo" style={{ height: 80, marginRight: 24 }} />
        <h1 style={{ fontWeight: 400, color: '#1d426a', fontSize: '2rem', margin: 0 }}>Reparaturauftrag</h1>
      </header>
              
              {/* Breadcrumbs */}
              <div style={{ padding: '1rem 1rem 0.5rem 1rem', borderBottom: '1px solid #f0f0f0' }}>
                <nav style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '14px', color: '#666' }}>
                  <button 
                    onClick={() => navigate('/')}
                    style={{ 
                      background: 'none', 
                      border: 'none', 
                      color: '#1d426a', 
                      cursor: 'pointer', 
                      textDecoration: 'underline',
                      fontSize: '14px',
                      padding: '4px 8px',
                      borderRadius: '4px',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseEnter={(e) => e.target.style.backgroundColor = '#f0f0f0'}
                    onMouseLeave={(e) => e.target.style.backgroundColor = 'transparent'}
                  >
                    Startseite
                  </button>
                  <span style={{ color: '#999' }}>/</span>
                  <span style={{ color: '#333', fontWeight: '500' }}>
                    {isDuplicating ? 'KV duplizieren (Doppelversorgung)' : isEditing ? 'Reperaturauftrag bearbeiten' : 'Reperaturauftrag erstellen'}
                  </span>
                  {(isEditing || isDuplicating) && (
                    <>
                      <span style={{ color: '#999' }}>/</span>
                      <button 
                        onClick={navigateToRepairList}
                        style={{ 
                          background: 'none', 
                          border: 'none', 
                          color: '#1d426a', 
                          cursor: 'pointer', 
                          textDecoration: 'underline',
                          fontSize: '14px',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseEnter={(e) => e.target.style.backgroundColor = '#f0f0f0'}
                        onMouseLeave={(e) => e.target.style.backgroundColor = 'transparent'}
                      >
                        Zurück zur Übersicht
                      </button>
                    </>
                  )}
                </nav>
              </div>
      
      {/* Customer Selection Section */}
      <div style={{
        maxWidth: 950,
        margin: '0 auto',
        padding: '0 2rem',
        marginTop: '2rem',
        marginBottom: '1rem'
      }}>
        <div style={{
          background: 'white',
          border: '1px solid #e0e0e0',
          borderRadius: 8,
          padding: '1.5rem',
          boxShadow: '0 1px 4px #0001'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <div style={{ fontWeight: 600, color: '#1d426a' }}>
              Kunde auswählen:
            </div>
            <button
              onClick={() => setShowAddAkustikerModal(true)}
              style={{
                padding: '8px 16px',
                background: '#28a745',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                fontSize: '14px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>+</span> Neuen Akustiker anlegen
            </button>
          </div>
          
          {/* Company Selection */}
          <div style={{ marginBottom: '1rem', maxWidth: 'Auto' }} className="customer-dropdown">
            <label style={{ position: 'relative', display: 'flex', marginBottom: '8px', fontWeight: '500', color: '#333' }}>
              Firma auswählen:
            </label>
            <div style={{ position: 'relative', width: '100%' }}>
              <div
                style={{
                  width: 'auto',
                  padding: '12px 16px',
                  border: '2px solid #e1e5e9',
                  borderRadius: '8px',
                  fontSize: '16px',
                  background: 'white',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
                onClick={() => setShowCompanyDropdown(!showCompanyDropdown)}
              >
                <span style={{ color: selectedCompany ? '#333' : '#999' }}>
                  {selectedCompany || 'Firma auswählen...'}
                </span>
                <span style={{ fontSize: '12px', color: '#666' }}>▼</span>
              </div>
              
              {/* Company Dropdown */}
              {showCompanyDropdown && (
                <div style={{
                  position: 'relative',
                  top: '100%',
                  left: 0,
                  right: 0,
                  background: 'white',
                  border: '1px solid #e1e5e9',
                  borderRadius: '8px',
                  maxHeight: '300px',
                  overflowY: 'auto',
                  zIndex: 1500,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                  width: '100%',
                  boxSizing: 'border-box'
                }}>
                  {/* Search Input */}
                  <div style={{ padding: '12px 16px', borderBottom: '1px solid #e1e5e9' }}>
                    <input
                      type="text"
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Firma suchen..."
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        border: '1px solid #e1e5e9',
                        borderRadius: '4px',
                        fontSize: '14px',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                  
                  {/* Company List */}
                  <div style={{ maxHeight: '250px', overflowY: 'auto' }}>
                    {filteredCompanies.length > 0 ? (
                      filteredCompanies.map((company, index) => (
                        <div
                          key={index}
                          onClick={() => handleCompanySelect(company.name)}
                          style={{
                            padding: '12px 16px',
                            cursor: 'pointer',
                            borderBottom: '1px solid #f0f0f0',
                            transition: 'background-color 0.2s'
                          }}
                          onMouseEnter={(e) => e.target.style.background = '#f8f9fa'}
                          onMouseLeave={(e) => e.target.style.background = 'white'}
                        >
                          <div style={{ fontWeight: '600', color: '#1d426a' }}>
                            {company.name}
                          </div>
                          <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
                            {company.branchCount} Filiale{company.branchCount !== 1 ? 'n' : ''}
                          </div>
                        </div>
                      ))
                    ) : (
                      <div style={{ padding: '16px', textAlign: 'center', color: '#666' }}>
                        Keine Firmen gefunden
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Branch Selection (if company selected) */}
          {selectedCompany && (
            <div style={{ marginBottom: '1rem', maxWidth: '100%' }} className="customer-dropdown">
              <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333' }}>
                Filiale auswählen:
              </label>
              <div style={{ position: 'relative', width: '100%' }}>
                <div
                  style={{
                    width: 'auto',
                    padding: '12px 16px',
                    border: '2px solid #e1e5e9',
                    borderRadius: '8px',
                    fontSize: '16px',
                    background: 'white',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}
                  onClick={() => setShowBranchDropdown(!showBranchDropdown)}
                >
                  <span style={{ color: selectedCustomer ? '#333' : '#999' }}>
                    {selectedCustomer ? (selectedCustomer.branch !== selectedCustomer.company ? selectedCustomer.branch : selectedCustomer.company) : 'Filiale auswählen...'}
                  </span>
                  <span style={{ fontSize: '12px', color: '#666' }}>▼</span>
                </div>
                
                {/* Branch Dropdown */}
                {showBranchDropdown && (
                  <div style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    right: 0,
                    background: 'white',
                    border: '1px solid #e1e5e9',
                    borderRadius: '8px',
                    maxHeight: '300px',
                    overflowY: 'auto',
                    zIndex: 1500,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                    width: '100%',
                    boxSizing: 'border-box'
                  }}>
                    {selectedCompanyBranches.map((branch, index) => (
                      <div
                        key={branch.id || index}
                        onClick={() => handleCustomerSelect(branch)}
                        style={{
                          padding: '12px 16px',
                          cursor: 'pointer',
                          borderBottom: '1px solid #f0f0f0',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseEnter={(e) => e.target.style.background = '#f8f9fa'}
                        onMouseLeave={(e) => e.target.style.background = 'white'}
                      >
                        <div style={{ fontWeight: '600', color: '#1d426a', marginBottom: '4px' }}>
                          {branch.branch !== branch.company ? branch.branch : branch.company}
                        </div>
                        <div style={{ fontSize: '14px', color: '#666' }}>
                          {branch.street}, {branch.location}, {branch.country}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          
          {/* Selected Customer Display */}
          {/* Workshop Date Field */}
          <div style={{
            background: '#f8f9fa',
            border: '1px solid #e1e5e9',
            borderRadius: '8px',
            padding: '1rem',
            marginTop: '1rem',
            marginBottom: '1rem'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
              <label style={{ fontWeight: '600', color: '#1d426a', fontSize: '14px', minWidth: '200px' }}>
                gesendet an die Werkstatt:
              </label>
              <input
                type="date"
                value={werkstattDate}
                onChange={handleWerkstattDate}
                style={{
                  padding: '8px 12px',
                  border: '1px solid #e1e5e9',
                  borderRadius: '4px',
                  fontSize: '14px',
                  minWidth: '150px'
                }}
              />
            </div>
          </div>
          
          {selectedCustomer && (
            <div style={{
              background: '#f8f9fa',
              border: '1px solid #e1e5e9',
              borderRadius: '8px',
              padding: '1rem',
              marginTop: '1rem'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                <div style={{ fontWeight: '600', color: '#1d426a' }}>
                  Ausgewählter Kunde:
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCustomer(null);
                    setSelectedCompany(null);
                    setCustomerSearch('');
                  }}
                  style={{
                    padding: '4px 8px',
                    fontSize: '12px',
                    background: '#dc3545',
                    color: 'white',
                    border: 'none',
                    borderRadius: '4px',
                    cursor: 'pointer'
                  }}
                >
                  Zurücksetzen
                </button>
              </div>
              <div style={{ fontSize: '16px', marginBottom: '0.25rem' }}>
                {selectedCustomer.branch !== selectedCustomer.company ? `${selectedCustomer.company} - ${selectedCustomer.branch}` : selectedCustomer.company}
              </div>
              <div style={{ fontSize: '14px', color: '#666' }}>
                {selectedCustomer.street}
              </div>
              <div style={{ fontSize: '14px', color: '#666' }}>
                {selectedCustomer.location}, {selectedCustomer.country}
              </div>
            </div>
          )}
        </div>
      </div>
      
      {/* Repair Order Details Table */}
      {selectedCustomer && (
        <div style={{
          maxWidth: 950,
          margin: '0 auto',
          padding: '0 2rem',
          marginBottom: '1rem'
        }}>
          <div style={{
            background: 'white',
            border: '1px solid #e0e0e0',
            borderRadius: 8,
            padding: '1.5rem',
            boxShadow: '0 1px 4px #0001'
          }}>
            <div style={{ fontWeight: '600', marginBottom: '1rem', color: '#1d426a' }}>
              Reparaturauftrag Details:
            </div>
            
            {/* 6-Column Table */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr 1fr',
              gap: '1rem',
              marginBottom: '1.5rem'
            }}>
              {/* Kommission */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Kommission ({kommission?.length || 0}/15):
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={kommission}
                    onChange={(e) => setKommission(e.target.value)}
                    placeholder="z.B. 020-5031"
                    maxLength={15}
                    style={getInputStyleWithValidation(kommission, 15, {
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    })}
                  />
                  <WarningTriangle 
                    show={kommission && kommission.length >= 15} 
                    message="Maximale Zeicheneingabe erreicht" 
                  />
                </div>
              </div>
              
              {/* Hersteller */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Hersteller ({hersteller?.length || 0}/12):
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={hersteller}
                    onChange={(e) => setHersteller(e.target.value)}
                    placeholder="z.B. HHM"
                    maxLength={12}
                    style={getInputStyleWithValidation(hersteller, 12, {
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    })}
                  />
                  <WarningTriangle 
                    show={hersteller && hersteller.length >= 12} 
                    message="Maximale Zeicheneingabe erreicht" 
                  />
                </div>
              </div>
              
              {/* Gerätetyp */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Gerätetyp ({geraetetyp?.length || 0}/23):
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={geraetetyp}
                    onChange={(e) => setGeraetetyp(e.target.value)}
                    placeholder="z.B. G400 Mini"
                    maxLength={23}
                    style={getInputStyleWithValidation(geraetetyp, 23, {
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    })}
                  />
                  <WarningTriangle 
                    show={geraetetyp && geraetetyp.length >= 23} 
                    message="Maximale Zeicheneingabe erreicht" 
                  />
                </div>
              </div>
              
              {/* Seriennummer */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Serien Nr. ({seriennummer?.length || 0}/13):
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={seriennummer}
                    onChange={(e) => setSeriennummer(e.target.value)}
                    placeholder="z.B. 53742513"
                    maxLength={13}
                    style={getInputStyleWithValidation(seriennummer, 13, {
                      width: '100%',
                      padding: '8px 12px',
                      border: seriennummerHint
                        ? (seriennummerHint.inGarantie ? '2px solid #ea580c' : '2px solid #ca8a04')
                        : '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                      background: seriennummerHint
                        ? (seriennummerHint.inGarantie ? '#fff7ed' : '#fefce8')
                        : undefined
                    })}
                  />
                  <WarningTriangle 
                    show={seriennummer && seriennummer.length >= 13} 
                    message="Maximale Zeicheneingabe erreicht" 
                  />
                </div>
                {seriennummerHint && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 6,
                      fontSize: 13,
                      fontWeight: 600,
                      color: seriennummerHint.inGarantie ? '#9a3412' : '#854d0e',
                      background: seriennummerHint.inGarantie ? '#ffedd5' : '#fef9c3',
                      border: `1px solid ${seriennummerHint.inGarantie ? '#fdba74' : '#fde047'}`
                    }}
                  >
                    {seriennummerHint.message}
                  </div>
                )}
              </div>
              
              {/* Werkstatteingang */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Werkstatteingang:
                </label>
                <input
                  type="date"
                  value={werkstatteingang}
                  onChange={(e) => setWerkstatteingang(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #e1e5e9',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              {/* Zubehör */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#333', fontSize: '14px' }}>
                  Zubehör ({zubehoer?.length || 0}/10):
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    value={zubehoer}
                    onChange={(e) => setZubehoer(e.target.value)}
                    placeholder="z.B. ex Hörer"
                    maxLength={10}
                    style={getInputStyleWithValidation(zubehoer, 10, {
                      width: '100%',
                      padding: '8px 12px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      boxSizing: 'border-box'
                    })}
                  />
                  <WarningTriangle 
                    show={zubehoer && zubehoer.length >= 10} 
                    message="Maximale Zeicheneingabe erreicht" 
                  />
                </div>
              </div>
            </div>
            
            {/* Workshop Notes Section */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'auto 1fr auto 1fr 1fr',
              gap: '1rem',
              alignItems: 'end'
            }}>
              <div style={{ fontWeight: '500', color: '#333', fontSize: '14px' }}>
                Rep. werkstatt Notiz: KV am:
              </div>
              <div>
                <input
                  type="date"
                  value={kvDate}
                  onChange={(e) => setKvDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #e1e5e9',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              <div style={{ fontWeight: '500', color: '#333', fontSize: '14px' }}>
                per:
              </div>
              <div>
                <select
                  value={perMethod}
                  onChange={(e) => setPerMethod(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #e1e5e9',
                    borderRadius: '4px',
                    fontSize: '14px',
                    boxSizing: 'border-box'
                  }}
                >
                  <option value="Fax">Fax</option>
                  <option value="Mail">Mail</option>
                </select>
              </div>

            </div>
          </div>
        </div>
      )}
      
      <div style={{
        display: 'grid',
        gridTemplateRows: 'auto 1fr auto',
        gap: '1.5rem',
        maxWidth: 950,
        margin: '2rem auto',
        padding: '2rem',
        background: '#fafbfc',
        borderRadius: 8,
        boxShadow: '0 2px 8px #0001'
      }}>
        {/* Top row: Zurücksetzen button */}
        <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
          <button
            type="button"
            onClick={handleReset}
            disabled={isDisabled}
            style={{
              padding: '6px 18px',
              fontSize: 15,
              background: isDisabled ? '#eee' : '#f5f5f5',
              color: isDisabled ? '#aaa' : '#1d426a',
              border: '1px solid #ccc',
              borderRadius: 6,
              cursor: isDisabled ? 'not-allowed' : 'pointer',
              alignSelf: 'center',
            }}
          >
            Zurücksetzen
          </button>
        </div>
        {/* Middle row: Main form content */}
        <form style={{ display: 'flex', flexDirection: 'row', gap: '2rem' }}>
          {/* Left column */}
          <div style={{ flex: 1, minWidth: 260 }}>
            {/* Kostenvoranschlag Section - Moved above Freigabe */}
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Kostenvoranschlag:</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input 
                  type="checkbox" 
                  checked={kostenvoranschlagChecked} 
                  onChange={(e) => setKostenvoranschlagChecked(e.target.checked)}
                  style={{ margin: 0 }}
                />
                <span>ab</span>
                <input 
                  type="text" 
                  value={kostenvoranschlagAmount} 
                  onChange={(e) => setKostenvoranschlagAmount(e.target.value)}
                  placeholder="0,00"
                  style={{
                    width: '80px',
                    padding: '4px 8px',
                    border: '1px solid #e1e5e9',
                    borderRadius: '4px',
                    fontSize: '14px',
                    fontFamily: 'Arial, sans-serif',
                    textAlign: 'center'
                  }}
                />
                <span>€ - netto</span>
              </div>
            </div>
            
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Bei Freigabe bitte ankreuzen:</div>
              {FREIGABE_OPTIONS.map((opt) => (
                <div key={opt} style={{ marginBottom: 4, textAlign: 'left' }}>
                  <label style={{ display: 'block', marginBottom: '4px' }}>
                    <input type="radio" name="freigabe" checked={freigabe === opt} onChange={() => handleFreigabe(opt)} />
                    <span style={{ marginLeft: '8px' }}>{opt}</span>
                </label>
                  {opt === 'Reparatur laut KV durchführen' && freigabe === opt && (
                    <div style={{ 
                      marginLeft: '24px', 
                      marginTop: '8px',
                      display: 'flex', 
                      flexDirection: 'column',
                      gap: '8px'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '14px', minWidth: '30px' }}>per:</span>
                        <select 
                          value={kvMethod} 
                          onChange={(e) => {
                            setKvMethod(e.target.value);
                            if (e.target.value === 'keine Angabe') {
                              setKvFreigabeDate('');
                            }
                          }}
                          style={{ 
                            padding: '4px 8px', 
                            borderRadius: '4px', 
                            border: '1px solid #ccc',
                            fontSize: '14px',
                            minWidth: '100px'
                          }}
                        >
                          <option value="keine Angabe">keine Angabe</option>
                          <option value="Mail">Mail</option>
                          <option value="Tel">Tel</option>
                          <option value="Fax">Fax</option>
                          <option value="Brief">Brief</option>
                        </select>
                      </div>
                      {kvMethod !== 'keine Angabe' && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '14px', minWidth: '30px' }}>am:</span>
                          <input 
                            type="date" 
                            value={kvFreigabeDate}
                            onChange={(e) => setKvFreigabeDate(e.target.value)}
                            style={{ 
                              padding: '4px 8px', 
                              borderRadius: '4px', 
                              border: '1px solid #ccc',
                              fontSize: '14px',
                              minWidth: '140px'
                            }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                  {(opt === 'Unrepariert zurückschicken' || opt === 'Verschrotten') && freigabe === opt && (
                    <div style={{ 
                      marginLeft: '24px', 
                      marginTop: '8px',
                      display: 'flex', 
                      flexDirection: 'column',
                      gap: '8px'
                    }}>
                      {opt === 'Unrepariert zurückschicken' && (
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                            <span>Fixpreis: {formatEuro(fixedPrices.unrepariert_zurueck)}</span>
                            {renderFixedPricePencil('unrepariert_zurueck')}
                          </div>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px' }}>
                            <input
                              type="checkbox"
                              checked={unrepariertKostenlos}
                              onChange={(e) => setUnrepariertKostenlos(e.target.checked)}
                            />
                            Kostenlos
                          </label>
                        </>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '14px', minWidth: '30px' }}>per:</span>
                        <select 
                          value={kvMethod} 
                          onChange={(e) => {
                            setKvMethod(e.target.value);
                            if (e.target.value === 'keine Angabe') {
                              setKvFreigabeDate('');
                            }
                          }}
                          style={{ 
                            padding: '4px 8px', 
                            borderRadius: '4px', 
                            border: '1px solid #ccc',
                            fontSize: '14px',
                            minWidth: '100px'
                          }}
                        >
                          <option value="keine Angabe">keine Angabe</option>
                          <option value="Mail">Mail</option>
                          <option value="Tel">Tel</option>
                          <option value="Fax">Fax</option>
                          <option value="Brief">Brief</option>
                        </select>
                      </div>
                      {kvMethod !== 'keine Angabe' && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '14px', minWidth: '30px' }}>am:</span>
                          <input 
                            type="date" 
                            value={kvFreigabeDate}
                            onChange={(e) => setKvFreigabeDate(e.target.value)}
                            style={{ 
                              padding: '4px 8px', 
                              borderRadius: '4px', 
                              border: '1px solid #ccc',
                              fontSize: '14px',
                              minWidth: '140px'
                            }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                  {opt === 'Garantie' && freigabe === opt && (
                    <div style={{ 
                      marginLeft: '24px', 
                      marginTop: '8px',
                      display: 'flex', 
                      alignItems: 'center',
                      gap: '8px'
                    }}>
                      <span style={{ fontSize: '14px' }}>auf Reparatur von:</span>
                      <input 
                        type="date" 
                        value={garantieDate}
                        onChange={(e) => setGarantieDate(e.target.value)}
                        style={{ 
                          padding: '4px 8px', 
                          borderRadius: '4px', 
                          border: '1px solid #ccc',
                          fontSize: '14px',
                          minWidth: '140px'
                        }}
                      />
                    </div>
                  )}
                  {opt === 'Reklamation' && freigabe === opt && (
                    <div style={{ 
                      marginLeft: '24px', 
                      marginTop: '8px',
                      display: 'flex', 
                      alignItems: 'center',
                      gap: '8px'
                    }}>
                      <span style={{ fontSize: '14px' }}>auf Reparatur von:</span>
                      <input 
                        type="date" 
                        value={reklamationDate}
                        onChange={(e) => setReklamationDate(e.target.value)}
                        style={{ 
                          padding: '4px 8px', 
                          borderRadius: '4px', 
                          border: '1px solid #ccc',
                          fontSize: '14px',
                          minWidth: '140px'
                        }}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Fehlerangaben:</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {FEHLERANGABEN.map((f) => (
                  <label key={f} style={{ fontSize: 15, textAlign: 'left' }}>
                    <input type="checkbox" checked={!!fehler[f]} onChange={() => handleFehler(f)} disabled={isDisabled} /> {f}
                  </label>
                ))}
                
                {/* Manual Fehlerangaben Entries */}
                <div style={{ marginTop: '8px', borderTop: '1px solid #e0e0e0', paddingTop: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                    <input 
                      type="checkbox" 
                      checked={manualFehlerChecked1} 
                      onChange={(e) => handleManualFehler1(e.target.checked)} 
                      disabled={isDisabled}
                      style={{ alignSelf: 'center' }}
                    />
                    <input
                      type="text"
                      value={manualFehler1}
                      onChange={(e) => setManualFehler1(e.target.value)}
                      placeholder="Manuelle Fehlerangabe 1"
                      style={{
                        flex: 1,
                        padding: '4px 8px',
                        border: '1px solid #e1e5e9',
                        borderRadius: '4px',
                        fontSize: '14px',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                  
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                    <input 
                      type="checkbox" 
                      checked={manualFehlerChecked2} 
                      onChange={(e) => handleManualFehler2(e.target.checked)} 
                      disabled={isDisabled}
                      style={{ alignSelf: 'center' }}
                    />
                    <input
                      type="text"
                      value={manualFehler2}
                      onChange={(e) => setManualFehler2(e.target.value)}
                      placeholder="Manuelle Fehlerangabe 2"
                      style={{
                        flex: 1,
                        padding: '4px 8px',
                        border: '1px solid #e1e5e9',
                        borderRadius: '4px',
                        fontSize: '14px',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                  
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <input 
                      type="checkbox" 
                      checked={manualFehlerChecked3} 
                      onChange={(e) => handleManualFehler3(e.target.checked)} 
                      disabled={isDisabled}
                      style={{ alignSelf: 'center' }}
                    />
                    <input
                      type="text"
                      value={manualFehler3}
                      onChange={(e) => setManualFehler3(e.target.value)}
                      placeholder="Manuelle Fehlerangabe 3"
                      style={{
                        flex: 1,
                        padding: '4px 8px',
                        border: '1px solid #e1e5e9',
                        borderRadius: '4px',
                        fontSize: '14px',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Kulanz:</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'left', alignItems: 'flex-start' }}>
                <label>
                  <input type="checkbox" checked={kulanz} onChange={(e) => handleKulanz(e.target.checked)} /> Kulanz
                </label>
                <div style={{ marginLeft: 24, marginTop: 4, opacity: kulanz ? 1 : 0.5, pointerEvents: kulanz ? 'auto' : 'none' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px' }}>
                <label>
                      <input type="radio" name="kulanzPorto" checked={kulanzPorto === 'ja'} disabled={!kulanz} onChange={() => handleKulanzPorto('ja')} /> Porto ja
                </label>
                <label>
                      <input type="radio" name="kulanzPorto" checked={kulanzPorto === 'nein'} disabled={!kulanz} onChange={() => handleKulanzPorto('nein')} /> Porto nein
                </label>
                    {country === 'AT' && (
                  <label>
                        <input type="radio" name="kulanzPorto" checked={kulanzPorto === 'austria'} disabled={!kulanz} onChange={() => handleKulanzPorto('austria')} /> Porto 14,90€
                      </label>
                    )}
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <input type="radio" name="kulanzPorto" checked={kulanzPorto === 'manual'} disabled={!kulanz} onChange={() => handleKulanzPorto('manual')} /> Porto manuell:
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={manualPorto}
                        onChange={(e) => setManualPorto(e.target.value)}
                        disabled={kulanzPorto !== 'manual' || !kulanz}
                        placeholder="0,00"
                        style={{
                          width: '60px',
                          padding: '2px 4px',
                          border: '1px solid #e1e5e9',
                          borderRadius: '4px',
                          fontSize: '12px',
                          opacity: kulanzPorto === 'manual' && kulanz ? 1 : 0.5
                        }}
                      />€
                  </label>
                </div>
              </div>
              </div>
            </div>
            
            {/* Werkstattausgang Section - Above Notizen */}
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Werkstattausgang:</div>
              <input
                type="date"
                value={werkstattausgang}
                onChange={(e) => setWerkstattausgang(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  border: '1px solid #e1e5e9',
                  borderRadius: '4px',
                  fontSize: '14px',
                  fontFamily: 'Arial, sans-serif',
                  boxSizing: 'border-box'  // This fixes the overflow issue
                }}
              />
            </div>
            
            {/* Notizen Section - Moved below Verfahren */}
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Notizen:</div>
              <textarea
                value={werkstattNotiz}
                onChange={(e) => setWerkstattNotiz(e.target.value)}
                placeholder="Weitere Notizen..."
                style={{
                  width: '100%',
                  minHeight: '120px',
                  padding: '12px',
                  border: '1px solid #e1e5e9',
                  borderRadius: '4px',
                  fontSize: '14px',
                  fontFamily: 'Arial, sans-serif',
                  resize: 'vertical',
                  boxSizing: 'border-box',
                  lineHeight: '1.4'
                }}
              />
            </div>
          </div>
          {/* Right column */}
          <div style={{ flex: 2, minWidth: 340 }}>
            <div style={boxStyle}>
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 16 }}>
                <label style={{ fontWeight: 600, minWidth: 180, textAlign: 'left' }}>Land:</label>
                <select value={country} onChange={handleCountry} style={{ fontSize: 16, padding: 4 }}>
                  {countryOptions.map((c) => (
                    <option key={c.key} value={c.key}>{c.label}</option>
                  ))}
                </select>
              </div>
            </div>
            
            {/* IDO/HDO Selection - Only for Germany */}
            {country === 'DE' && (
              <div style={boxStyle}>
                <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Arbeitszeit Typ:</div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="idoHdo" 
                      checked={idoHdo === 'HDO'} 
                      onChange={() => handleIdoHdo('HDO')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>HDO ({formatEuro(fixedPrices.arbeitszeit_hdo)})</span>
                    {renderFixedPricePencil('arbeitszeit_hdo')}
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="idoHdo" 
                      checked={idoHdo === 'IDO'} 
                      onChange={() => handleIdoHdo('IDO')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>IDO ({formatEuro(fixedPrices.arbeitszeit_ido)})</span>
                    {renderFixedPricePencil('arbeitszeit_ido')}
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="idoHdo" 
                      checked={idoHdo === 'SCHWIERIG'} 
                      onChange={() => handleIdoHdo('SCHWIERIG')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>Schwierige Fälle ({formatEuro(fixedPrices.arbeitszeit_schwierig)})</span>
                    {renderFixedPricePencil('arbeitszeit_schwierig')}
                  </label>
                </div>
              </div>
            )}
            
            {/* Austrian Arbeitszeit Selection - Only for Austria */}
            {country === 'AT' && (
              <div style={boxStyle}>
                <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Arbeitszeit Typ (Österreich):</div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="austriaArbeitszeit" 
                      checked={austriaArbeitszeit === '22'} 
                      onChange={() => setAustriaArbeitszeit('22')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>{formatEuro(fixedPrices.arbeitszeit_at_22)}</span>
                    {renderFixedPricePencil('arbeitszeit_at_22')}
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="austriaArbeitszeit" 
                      checked={austriaArbeitszeit === '26'} 
                      onChange={() => setAustriaArbeitszeit('26')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>{formatEuro(fixedPrices.arbeitszeit_at_26)}</span>
                    {renderFixedPricePencil('arbeitszeit_at_26')}
                  </label>
                </div>
              </div>
            )}
            
            {/* Alle 5 standard Arbeitspositionen anwählen */}
            <div style={boxStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input 
                    type="checkbox" 
                    checked={selectAllStandard}
                    onChange={(e) => handleSelectAllStandard(e.target.checked)}
                    style={{ margin: 0 }}
                  />
                  <span style={{ fontSize: 14, fontWeight: 500 }}>Alle 5 standard Arbeitspositionen anwählen</span>
                </label>
                <div 
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: '50%',
                    backgroundColor: '#1d426a',
                    color: 'white',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 10,
                    fontWeight: 'bold',
                    cursor: 'help',
                    position: 'relative'
                  }}
                  title={`Fehlerdiagnose (${formatEuro(fixedPrices.fehlerdiagnose)}) • Reinigung (${formatEuro(fixedPrices.reinigung)}) • Kleinmaterial (${formatEuro(fixedPrices.kleinmaterial)}) • Arbeitszeit (je nach Typ) • Endkontrolle (${formatEuro(fixedPrices.endkontrolle)})`}
                >
                  i
                </div>
              </div>
            </div>
            
            <div style={boxStyle}>
              <div style={{ fontWeight: 600, marginBottom: 8, textAlign: 'left' }}>Ausgeführte Arbeiten:</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                {(() => {
                  const nearcomIdx = arbeitenCatalog.findIndex((a) => a.key === 'nearcom');
                  const before = arbeitenCatalog.slice(0, nearcomIdx + 1);
                  const after = arbeitenCatalog.slice(nearcomIdx + 1);
                  // Arbeitszeit-Preis per Bleistift bei Typ-Auswahl (IDO/HDO/AT), nicht nochmal hier
                  const fixedArbeitKeys = {
                    fehlerdiagnose: 'fehlerdiagnose',
                    reinigung: 'reinigung',
                    kleinmaterial: 'kleinmaterial',
                    endkontrolle: 'endkontrolle'
                  };
                  const renderArbeitRow = (a) => {
                  const checked = !!arbeiten[a.key];
                  const showPrice = !hideFields && a.price && a.price !== 'country';
                  const showCountryPrice = !hideFields && a.price === 'country';
                  const showInput = !hideFields && !a.price;
                  const pencilKey = fixedArbeitKeys[a.key];
                  return (
                    <div key={a.key} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 16, textAlign: 'left', minHeight: 36, width: '100%' }}>
                      <input type="checkbox" checked={checked} onChange={() => handleArbeiten(a.key)} disabled={isDisabled} style={{ alignSelf: 'center', flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, paddingRight: 10, alignSelf: 'center', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.label}</span>
                      {(showPrice || showCountryPrice) && (
                        <div style={{ display: 'flex', alignItems: 'center', fontSize: 15, color: checked ? '#222' : '#888', marginLeft: 'auto', flexShrink: 0 }}>
                          <span>{showPrice ? Number(a.price).toFixed(2).replace('.', ',') : arbeitszeit.toFixed(2).replace('.', ',')}</span>
                          <span style={{ marginLeft: 4 }}>€</span>
                          {pencilKey && renderFixedPricePencil(pencilKey)}
                        </div>
                      )}
                      {showInput && (
                        <div style={{ display: 'flex', alignItems: 'center', fontSize: 15, marginLeft: 'auto', flexShrink: 0 }}>
                          <input
                            type="text"
                            value={arbeitenManual[a.key] || ''}
                            onChange={e => handleArbeitenManual(a.key, e.target.value)}
                            style={{ fontSize: 15, width: 70, color: checked ? '#222' : '#888', background: checked ? '#fff' : '#f5f5f5', borderColor: checked ? '#ccc' : '#eee', textAlign: 'center' }}
                            inputMode="decimal"
                            pattern="[0-9,]*"
                            disabled={!checked || isDisabled || kulanz}
                          />
                          <span style={{ marginLeft: 4, color: checked ? '#222' : '#888' }}>€</span>
                        </div>
                      )}
                    </div>
                  );
                  };
                  return (
                    <>
                      {before.map(renderArbeitRow)}
                      {!hideFields && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', width: '100%' }}>
                          <div style={{ flex: 1, height: 2, background: '#28a745', borderRadius: 1 }} />
                          <button
                            type="button"
                            title="Position hinzufügen"
                            disabled={isDisabled || customArbeiten.length >= MAX_CUSTOM_ARBEITEN}
                            onClick={() => {
                              if (customArbeiten.length >= MAX_CUSTOM_ARBEITEN) return;
                              setCustomArbeiten((prev) => [
                                ...prev,
                                { id: `c_${Date.now()}_${prev.length}`, checked: true, label: '', price: '' }
                              ]);
                            }}
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: '50%',
                              border: '2px solid #28a745',
                              background: customArbeiten.length >= MAX_CUSTOM_ARBEITEN ? '#e8f5e9' : '#28a745',
                              color: customArbeiten.length >= MAX_CUSTOM_ARBEITEN ? '#88bb88' : '#fff',
                              fontSize: 18,
                              fontWeight: 700,
                              lineHeight: 1,
                              cursor: (isDisabled || customArbeiten.length >= MAX_CUSTOM_ARBEITEN) ? 'not-allowed' : 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              padding: 0,
                              flexShrink: 0
                            }}
                          >
                            +
                          </button>
                          <div style={{ flex: 1, height: 2, background: '#28a745', borderRadius: 1 }} />
                        </div>
                      )}
                      {customArbeiten.map((row, idx) => (
                        <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 16, textAlign: 'left', minHeight: 36, width: '100%', position: 'relative' }}>
                          <button
                            type="button"
                            title="Entfernen"
                            disabled={isDisabled}
                            onClick={() => setCustomArbeiten((prev) => prev.filter((_, i) => i !== idx))}
                            style={{
                              position: 'absolute',
                              left: -22,
                              width: 18,
                              border: 'none',
                              background: 'transparent',
                              color: '#dc3545',
                              cursor: isDisabled ? 'not-allowed' : 'pointer',
                              fontSize: 16,
                              lineHeight: 1,
                              padding: 0,
                              opacity: isDisabled ? 0.4 : 1
                            }}
                          >
                            ×
                          </button>
                          <input
                            type="checkbox"
                            checked={!!row.checked}
                            disabled={isDisabled}
                            onChange={() => setCustomArbeiten((prev) => prev.map((r, i) => i === idx ? { ...r, checked: !r.checked } : r))}
                            style={{ alignSelf: 'center', flexShrink: 0 }}
                          />
                          <input
                            type="text"
                            value={row.label || ''}
                            placeholder="Bezeichnung"
                            disabled={isDisabled}
                            onChange={(e) => setCustomArbeiten((prev) => prev.map((r, i) => i === idx ? { ...r, label: e.target.value } : r))}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontSize: 15,
                              padding: '2px 6px',
                              border: '1px solid #ccc',
                              borderRadius: 3,
                              background: row.checked ? '#fff' : '#f5f5f5',
                              color: row.checked ? '#222' : '#888'
                            }}
                          />
                          <div style={{ display: 'flex', alignItems: 'center', fontSize: 15, marginLeft: 'auto', flexShrink: 0 }}>
                            <input
                              type="text"
                              value={row.price || ''}
                              placeholder="0,00"
                              disabled={isDisabled || !row.checked || kulanz}
                              onChange={(e) => {
                                let value = e.target.value.replace(/[^0-9,]/g, '');
                                value = value.replace(/(,.*),/g, '$1');
                                setCustomArbeiten((prev) => prev.map((r, i) => i === idx ? { ...r, price: value } : r));
                              }}
                              style={{
                                fontSize: 15,
                                width: 70,
                                textAlign: 'center',
                                color: row.checked ? '#222' : '#888',
                                background: row.checked ? '#fff' : '#f5f5f5',
                                borderColor: row.checked ? '#ccc' : '#eee'
                              }}
                              inputMode="decimal"
                            />
                            <span style={{ marginLeft: 4, color: row.checked ? '#222' : '#888' }}>€</span>
                          </div>
                        </div>
                      ))}
                      {after.map(renderArbeitRow)}
                    </>
                  );
                })()}
              </div>
            </div>
            <div style={{ ...boxStyle, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', marginTop: 20 }}>
              {/* Porto Toggle Section */}
              <div style={{ width: '100%', marginBottom: 16, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, fontWeight: 500, color: '#666' }}>Porto & Verpackung:</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input 
                    type="radio" 
                    name="portoToggle" 
                    checked={kulanzPorto === 'ja'} 
                    onChange={() => handleKulanzPorto('ja')}
                    style={{ margin: 0 }}
                  /> 
                  <span style={{ fontSize: 14 }}>Porto ja</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input 
                    type="radio" 
                    name="portoToggle" 
                    checked={kulanzPorto === 'nein'} 
                    onChange={() => handleKulanzPorto('nein')}
                    style={{ margin: 0 }}
                  /> 
                  <span style={{ fontSize: 14 }}>Porto nein</span>
                </label>
                {country === 'AT' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input 
                      type="radio" 
                      name="portoToggle" 
                      checked={kulanzPorto === 'austria'} 
                      onChange={() => handleKulanzPorto('austria')}
                      style={{ margin: 0 }}
                    /> 
                    <span style={{ fontSize: 14 }}>Porto {formatEuro(fixedPrices.porto_at_special)}</span>
                    {renderFixedPricePencil('porto_at_special')}
                  </label>
                )}
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input 
                    type="radio" 
                    name="portoToggle" 
                    checked={kulanzPorto === 'manual'} 
                    onChange={() => handleKulanzPorto('manual')}
                    style={{ margin: 0 }}
                  /> 
                  <span style={{ fontSize: 14 }}>Porto manuell:</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={manualPorto}
                    onChange={(e) => setManualPorto(e.target.value)}
                    disabled={kulanzPorto !== 'manual'}
                    placeholder="0,00"
                    style={{
                      width: '70px',
                      padding: '4px 6px',
                      border: '1px solid #e1e5e9',
                      borderRadius: '4px',
                      fontSize: '14px',
                      opacity: kulanzPorto === 'manual' ? 1 : 0.5
                    }}
                  />
                  <span style={{ fontSize: 14 }}>€</span>
                </label>
                </div>
              
              <div style={{ width: '100%', display: 'grid', gridTemplateColumns: 'max-content max-content', gridTemplateRows: 'max-content max-content', justifyContent: 'end', alignItems: 'center', gap: '0 32px' }}>
                
                <div style={{ fontSize: 20, fontWeight: 700, color: '#1d426a', textAlign: 'right', gridColumn: 1, gridRow: 1 }}>
                  Nettopreis:
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, color: '#1d426a', textAlign: 'right', gridColumn: 2, gridRow: 1 }}>
                  {net.toFixed(2).replace('.', ',')} €
                </div>

                <div style={{ fontSize: 16, fontWeight: 500, color: '#222', textAlign: 'right', gridColumn: 1, gridRow: 2 }}>
                  + Porto & Verpackung:
              </div>
                <div style={{ fontSize: 16, fontWeight: 500, color: '#222', textAlign: 'right', gridColumn: 2, gridRow: 2 }}>
                  {porto.toFixed(2).replace('.', ',')} €
                </div>

              </div>
            </div>
          </div>
        </form>
        
        {/* Add New Akustiker Modal */}
        <AddAkustikerModal
          isOpen={showAddAkustikerModal}
          onClose={() => setShowAddAkustikerModal(false)}
          onSubmit={handleAddAkustiker}
          newAkustiker={newAkustiker}
          setNewAkustiker={setNewAkustiker}
        />
        
        {/* Bottom row: Save and PDF Export buttons */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button
            type="button"
            onClick={handleLogout}
            style={{ padding: '8px 18px', fontSize: 15, background: '#dc3545', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
          >
            Abmelden
          </button>
          <div style={{ display: 'flex', gap: '1rem' }}>
            <button
              type="button"
              onClick={handleSaveRepairOrder}
              disabled={!selectedCustomer || isSavingRepairOrder || isAutoSaving}
              style={{ 
                padding: '8px 18px', 
                fontSize: 15, 
                background: selectedCustomer && !isSavingRepairOrder && !isAutoSaving ? '#28a745' : '#6c757d', 
                color: '#fff', 
                border: 'none', 
                borderRadius: 6, 
                cursor: selectedCustomer && !isSavingRepairOrder && !isAutoSaving ? 'pointer' : 'not-allowed',
                opacity: selectedCustomer && !isSavingRepairOrder && !isAutoSaving ? 1 : 0.6
              }}
            >
              {isSavingRepairOrder ? 'Speichern...' : isAutoSaving ? 'Auto-Speichern...' : 'Speichern'}
            </button>
            {hasUnsavedChanges && !isAutoSaving && !isSavingRepairOrder && (
              <span style={{ 
                fontSize: '12px', 
                color: '#ffc107', 
                marginLeft: '8px',
                fontWeight: '500'
              }}>
                • Ungespeicherte Änderungen
              </span>
            )}
          <button
            type="button"
            onClick={handlePdfExport}
            style={{ padding: '8px 18px', fontSize: 15, background: '#1d426a', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
          >
            PDF Export
          </button>
        </div>
      </div>
    </div>
            </>
          } />
                  </Routes>
        );
        return (
          <ModernShell onLogout={handleLogout} navigate={navigate} role={userRole}>
            {appRoutes}
          </ModernShell>
        );
      })()}
                </div>

        // /* Success Message Modal */
        // {showSuccessModal && (
        //   <div style={{
        //     position: 'fixed',
        //     top: 0,
        //     left: 0,
        //     right: 0,
        //     bottom: 0,
        //     background: 'rgba(0, 0, 0, 0.5)',
        //     display: 'flex',
        //     justifyContent: 'center',
        //     alignItems: 'center',
        //     zIndex: 1000
        //   }}>
        //     <div style={{
        //       background: 'white',
        //       borderRadius: '8px',
        //       padding: '2rem',
        //       maxWidth: '400px',
        //       width: '90%',
        //       textAlign: 'center',
        //       boxShadow: '0 4px 20px rgba(0, 0, 0, 0.15)'
        //     }}>
        //       <div style={{
        //         width: '60px',
        //         height: '60px',
        //         background: '#28a745',
        //         borderRadius: '50%',
        //         margin: '0 auto 1rem auto',
        //         display: 'flex',
        //         alignItems: 'center',
        //         justifyContent: 'center'
        //       }}>
        //         <svg width="30" height="30" viewBox="0 0 24 24" fill="white">
        //           <path d="M9,20.42L2.79,14.21L5.62,11.38L9,14.77L18.88,4.88L21.71,7.71L9,20.42Z"/>
        //         </svg>
        //       </div>
        //       <h3 style={{ margin: '0 0 1rem 0', color: '#333', fontSize: '18px' }}>
        //         Erfolgreich!
        //       </h3>
        //       <p style={{ margin: '0 0 2rem 0', fontSize: '16px', color: '#666', lineHeight: '1.5' }}>
        //         {successMessage}
        //       </p>
        //       <button
        //         onClick={() => setShowSuccessModal(false)}
        //         style={{
        //           padding: '12px 24px',
        //           background: '#1d426a',
        //           color: 'white',
        //           border: 'none',
        //           borderRadius: '6px',
        //           cursor: 'pointer',
        //           fontSize: '14px',
        //           fontWeight: '500',
        //           transition: 'all 0.2s ease'
        //         }}
        //         onMouseEnter={(e) => {
        //           e.target.style.transform = 'scale(1.05)';
        //         }}
        //         onMouseLeave={(e) => {
        //           e.target.style.transform = 'scale(1)';
        //         }}
        //       >
        //         Verstanden
        //       </button>
        //     </div>
        //   </div>
        // )}

        )}






// Main App component that wraps AppContent with Router
function App() {
  return (
    <Router>
      <NoticeProvider>
        <AppContent />
      </NoticeProvider>
    </Router>
  );
}

export default App;

