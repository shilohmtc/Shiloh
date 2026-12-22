'use strict';

const { workspaceBadgeWorkerScript, workspaceBadgeClientScript } = require('./workspaceAppBadge');

const { workspaceAccountSetupScript } = require('./workspaceAccountSetup');

const { appRelease } = require('./appRelease');
const renderIphoneInstallGuide = require('../../public/my-shiloh/assets/iphone-install-guide');
const { confirmationClientScript } = require('./workspaceConfirmation');
const PWA_VERSION = 'official-brand-v2';
const APP_RELEASE = appRelease();
const PWA_BASE = '/calendar/pwa';
const STATIC_CACHE_PREFIX = 'shiloh-pwa-static-';
const STATIC_CACHE_NAME = `${STATIC_CACHE_PREFIX}${PWA_VERSION}`;
const ICON_URLS = Object.freeze([
  `${PWA_BASE}/icon-192.png?v=${PWA_VERSION}`,
  `${PWA_BASE}/icon-512.png?v=${PWA_VERSION}`,
  `${PWA_BASE}/icon-maskable-512.png?v=${PWA_VERSION}`,
]);
const FAVICON_LINK = `<link rel="icon" href="${ICON_URLS[0]}" type="image/png" sizes="192x192">`;
const SVG_ICON_URLS = Object.freeze([
  `${PWA_BASE}/icon-192.svg?v=${PWA_VERSION}`,
  `${PWA_BASE}/icon-512.svg?v=${PWA_VERSION}`,
]);

function workspacePwaManifest() {
  return {
    name: 'Shiloh Workspace',
    short_name: 'Workspace',
    description: 'Shiloh Workspace for authorized clinic staff.',
    id: `${PWA_BASE}/launch`,
    start_url: `${PWA_BASE}/launch`,
    scope: '/calendar/',
    display: 'standalone',
    background_color: '#fffcf7',
    theme_color: '#17382d',
    icons: [
      { src: ICON_URLS[0], sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: ICON_URLS[1], sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: ICON_URLS[2], sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

function workspacePwaIconSvg(size = 192) {
  const dimension = Number(size) === 512 ? 512 : 192;
  const png = `/assets/pwa/shiloh-pwa-${dimension}.png?v=${PWA_VERSION}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" role="img" aria-label="Shiloh"><image width="${dimension}" height="${dimension}" href="${png}"/></svg>`;
}

function workspaceIosBrowserGuideMarkup() {
  return `<div data-workspace-ios-guide><label class="shiloh-ios-browser-choice">Browser<select data-workspace-ios-browser aria-label="iPhone browser"><option value="">Choose Safari or Chrome</option><option value="safari" selected>Safari</option><option value="chrome">Chrome</option></select></label><p class="shiloh-ios-browser-copy" data-workspace-ios-browser-copy role="status" aria-live="polite">Safari steps. Pictures are guides, not buttons.</p><ol class="iphone-guide-steps" data-workspace-ios-browser-steps></ol></div>`;
}

// One presentation-only binding serves the public doorway and in-page guide.
function bindWorkspaceIosInstallBrowser(root, detected = 'safari') {
  const select = root.querySelector('[data-workspace-ios-browser]');
  if (!select) return;
  const copy = root.querySelector('[data-workspace-ios-browser-copy]');
  const steps = root.querySelector('[data-workspace-ios-browser-steps]');
  function paint() {
    const browser = select.value;
    steps.hidden = !['safari', 'chrome'].includes(browser);
    const name = browser === 'chrome' ? 'Chrome' : 'Safari';
    copy.textContent = steps.hidden ? 'Choose Safari or Chrome. If you’re in another app, open this page in your chosen browser first.'
      : browser === detected ? `${name} steps. Pictures are guides, not buttons.` : `Open this page in ${name} first. Pictures are guides, not buttons.`;
    renderIphoneInstallGuide(steps, browser, { appName: 'Shiloh Workspace' });
  }
  select.value = detected;
  select.addEventListener('change', paint);
  paint();
}

function workspaceIosInstallGuideBaseStyles() {
  return `.shiloh-ios-install{position:fixed;right:max(14px,env(safe-area-inset-right));bottom:max(14px,env(safe-area-inset-bottom));left:max(14px,env(safe-area-inset-left));z-index:130;color:#20322b;font:400 .94rem/1.42 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.shiloh-ios-invite{box-sizing:border-box;display:grid;grid-template-columns:46px minmax(0,1fr);gap:12px;width:min(100%,430px);margin-left:auto;padding:14px;border:1px solid #cfdbd3;border-radius:18px;background:#fffdf9;box-shadow:0 14px 42px rgba(20,45,35,.2)}.shiloh-ios-mark{display:grid;place-items:center;width:46px;height:46px;border-radius:13px;background:#17382d;color:#fff;font-size:1.35rem;font-weight:850}.shiloh-ios-copy{min-width:0}.shiloh-ios-eyebrow{margin:0 0 2px;color:#496b5a;font-size:.68rem;font-weight:850;letter-spacing:.11em}.shiloh-ios-title{display:block;margin:0 0 2px;font-size:1.02rem}.shiloh-ios-description{margin:0;color:#5e7067;font-size:.88rem}.shiloh-ios-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:11px}.shiloh-ios-button{min-height:44px;border:1px solid #496b5a;border-radius:999px;padding:9px 15px;background:#496b5a;color:#fff;font:inherit;font-weight:800;cursor:pointer}.shiloh-ios-button.secondary{background:#fffdf9;color:#294c3c}.shiloh-ios-layer[hidden],[data-workspace-ios-guide] [hidden]{display:none!important}.shiloh-ios-layer{position:fixed;inset:0;z-index:131;display:grid;align-items:end}.shiloh-ios-backdrop{position:absolute;inset:0;width:100%;height:100%;border:0;background:rgba(14,31,25,.48);cursor:pointer}.shiloh-ios-sheet{position:relative;box-sizing:border-box;width:min(100%,520px);max-height:min(88vh,720px);margin:0 auto;padding:20px 20px max(20px,env(safe-area-inset-bottom));overflow:auto;border-radius:24px 24px 0 0;background:#fffdf9;box-shadow:0 -12px 44px rgba(14,31,25,.24)}.shiloh-ios-sheet-head{display:flex;align-items:start;justify-content:space-between;gap:16px}.shiloh-ios-sheet h2{margin:3px 0 6px;font-size:1.32rem;line-height:1.18}.shiloh-ios-sheet-intro{margin:0;color:#5e7067}.shiloh-ios-close{flex:0 0 44px;width:44px;height:44px;border:1px solid #d6dfd8;border-radius:999px;background:#fff;color:#20322b;font:700 1.4rem/1 system-ui;cursor:pointer}.shiloh-ios-steps{display:grid;gap:12px;margin:20px 0;padding:0;list-style:none;counter-reset:install-step}.shiloh-ios-step{counter-increment:install-step;display:grid;grid-template-columns:38px minmax(0,1fr);gap:12px;align-items:start;padding:13px;border:1px solid #dfe5df;border-radius:14px;background:#f5f8f5}.shiloh-ios-step:before{content:counter(install-step);display:grid;place-items:center;width:38px;height:38px;border-radius:50%;background:#dfeae3;color:#294c3c;font-weight:850}.shiloh-ios-step strong{display:block;margin-bottom:2px}.shiloh-ios-step strong:has(.shiloh-ios-share-example){display:flex;align-items:center;gap:8px}.shiloh-ios-share-example{box-sizing:content-box;flex:0 0 28px;width:28px;height:28px;padding:5px;border:2px solid #a33a32;border-radius:50%;color:#20322b}.shiloh-ios-step span{color:#5e7067;font-size:.88rem}.shiloh-ios-page-menu-example{box-sizing:content-box;flex:0 0 28px;width:28px;height:28px;padding:6px;border-radius:10px;background:#20322b;color:#fff}.shiloh-ios-share-example.shiloh-ios-inline-share{display:inline-block;vertical-align:middle;margin:0 3px}.shiloh-ios-step strong:has(.shiloh-ios-page-menu-example){display:flex;align-items:center;gap:8px}.shiloh-ios-step strong [data-workspace-ios-first-title]{color:#20322b;font-size:inherit}.shiloh-ios-sheet .shiloh-ios-button{width:100%}.shiloh-ios-browser-choice{display:flex;align-items:center;gap:10px;margin:12px 0 8px;font-size:.8rem;font-weight:800}.shiloh-ios-browser-choice select{flex:1;min-width:0;min-height:44px;padding:8px;border:1px solid #cfdbd3;border-radius:10px;background:#fff;color:#20322b;font:400 16px/1.3 system-ui,sans-serif}.shiloh-ios-browser-copy{overflow-wrap:anywhere;margin:0;color:#5e7067;font-size:.8rem;line-height:1.4}.shiloh-ios-sheet-intro{font-size:.88rem}.shiloh-ios-steps{gap:8px;margin:12px 0}.shiloh-ios-step{padding:10px}@media(min-width:560px){.shiloh-ios-install{left:auto}.shiloh-ios-layer{align-items:center;padding:24px}.shiloh-ios-sheet{border-radius:24px}}@media(max-width:360px){.shiloh-ios-invite{grid-template-columns:40px minmax(0,1fr);padding:12px}.shiloh-ios-mark{width:40px;height:40px}.shiloh-ios-actions{display:grid;grid-template-columns:1fr 1fr}.shiloh-ios-button{padding-inline:10px}}`;
}

function iphoneGuideAlignmentStyles() {
  return "/* Equal control slots keep every browser action aligned. Icons are illustrations. */\n.iphone-guide-steps{display:grid!important;gap:8px!important;margin:12px 0!important;padding:0!important;list-style:none!important;counter-reset:none!important}\n.iphone-guide-steps[hidden],.iphone-guide-finish[hidden]{display:none!important}.iphone-guide-steps>li{display:grid!important;grid-template-columns:22px 40px minmax(0,1fr)!important;gap:8px!important;align-items:start!important;padding:10px!important;margin:0!important;border:1px solid #dfe5df;border-radius:14px;background:#fffdf9}\n.iphone-guide-steps>li::before{display:none!important}\n.iphone-guide-steps .iphone-guide-number{display:grid!important;place-items:center;width:22px;height:22px;margin:9px 0 0!important;border-radius:50%;background:#e7eee9;color:#294c3c;font:800 11px/1 system-ui,sans-serif}\n.iphone-guide-steps .iphone-control-ring{display:grid!important;place-items:center;box-sizing:border-box;width:40px;height:40px;margin:0!important;padding:6px;border:2px solid #a33a32;border-radius:50%;color:#20322b;background:#fff}\n.iphone-control-icon{display:block;width:24px;height:24px;overflow:visible;fill:currentColor;flex:none}\n.iphone-control-page-menu{box-sizing:border-box;padding:3px;border-radius:6px;background:#20322b;color:#fff}\n.iphone-control-more{box-sizing:border-box;padding:3px;border-radius:50%;background:#526159;color:#fff}\n.iphone-guide-copy{min-width:0;padding-top:2px}.iphone-guide-copy>strong{display:block!important;margin:0 0 3px!important;color:#20322b;font-size:14px!important;line-height:1.35!important}.iphone-guide-copy>span{display:block;margin:0!important;color:#5e7067;font-size:12px!important;line-height:1.4!important;overflow-wrap:anywhere}\n.iphone-guide-finish{margin:10px 0 12px!important;color:#52675a;font-size:12px;line-height:1.4}\n";
}

function workspaceIosInstallGuideStyles() {
  return `${workspaceIosInstallGuideBaseStyles()}${iphoneGuideAlignmentStyles()}.shiloh-ios-mark{overflow:hidden;background:#faf7f0 url('${ICON_URLS[0]}') center/cover no-repeat;color:transparent;font-size:0}`;
}

function workspaceIosInstallGuideMarkup({ open = false } = {}) {
  return `<div class="shiloh-ios-install" data-shiloh-ios-install><aside class="shiloh-ios-invite" aria-label="Install Shiloh Workspace"><div class="shiloh-ios-mark" aria-hidden="true">S</div><div class="shiloh-ios-copy"><p class="shiloh-ios-eyebrow">SHILOH WORKSPACE</p><strong class="shiloh-ios-title">Keep Shiloh close</strong><p class="shiloh-ios-description">Open Calendar faster from your Home Screen.</p><div class="shiloh-ios-actions"><button class="shiloh-ios-button" type="button" data-shiloh-ios-install-open aria-controls="shiloh-ios-install-sheet" aria-expanded="${open}">Show me how</button><button class="shiloh-ios-button secondary" type="button" data-shiloh-ios-install-dismiss>Not now</button></div></div></aside><div class="shiloh-ios-layer" data-shiloh-ios-install-layer${open ? '' : ' hidden'}><button class="shiloh-ios-backdrop" type="button" tabindex="-1" aria-label="Close installation guide" data-shiloh-ios-install-close></button><section class="shiloh-ios-sheet" id="shiloh-ios-install-sheet" role="dialog" aria-modal="true" aria-labelledby="shiloh-ios-install-title"><header class="shiloh-ios-sheet-head"><div><p class="shiloh-ios-eyebrow">IPHONE STEPS</p><h2 id="shiloh-ios-install-title">Add Shiloh Workspace to your iPhone.</h2><p class="shiloh-ios-sheet-intro">You won’t find it in the App Store. Add it from Safari or Chrome.</p></div><button class="shiloh-ios-close" type="button" aria-label="Close installation guide" data-shiloh-ios-install-close>×</button></header>${workspaceIosBrowserGuideMarkup()}<button class="shiloh-ios-button" type="button" data-shiloh-ios-install-dismiss>Got it</button></section></div></div>`;
}

function workspacePwaHeadMarkup() {
  return [
    `<link rel="manifest" href="${PWA_BASE}/manifest.webmanifest?v=${PWA_VERSION}">`,
    '<meta name="theme-color" content="#17382d">',
    '<meta name="application-name" content="Shiloh Workspace">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
    '<meta name="apple-mobile-web-app-title" content="Shiloh Workspace">',
    FAVICON_LINK,
    `<link rel="apple-touch-icon" sizes="180x180" href="${PWA_BASE}/apple-touch-icon-180.png?v=${PWA_VERSION}">`,
    `<script src="${PWA_BASE}/client.js?v=${PWA_VERSION}" defer></script>`,
  ].join('');
}

function decorateWorkspacePwaHtml(html, { updatesOnly = false } = {}) {
  const source = String(html || '');
  if (!source.includes('</head>') || source.includes(`${PWA_BASE}/client.js`)) return source;
  const markup = updatesOnly ? `${FAVICON_LINK}<script src="${PWA_BASE}/client.js?v=${PWA_VERSION}" defer></script>` : workspacePwaHeadMarkup();
  return source.replace('</head>', `${markup}</head>`);
}

function workspaceInstallPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Install Shiloh Workspace</title>${workspacePwaHeadMarkup()}<style>${workspaceIosInstallGuideStyles()}body{margin:0;background:#f7f5ef;color:#20322b;font:16px/1.5 system-ui,sans-serif}main{box-sizing:border-box;min-height:100dvh;display:grid;place-items:center;padding:24px}article{box-sizing:border-box;width:min(100%,480px);padding:28px;border:1px solid #dfe5df;border-radius:24px;background:#fffdf9;box-shadow:0 16px 50px #142d231c}.mark{width:64px;height:64px;border-radius:16px}h1{margin:18px 0 8px;font-size:1.7rem;line-height:1.15}p{color:#52675a}button,a.action{box-sizing:border-box;display:block;width:100%;min-height:48px;margin-top:16px;border:0;border-radius:12px;padding:12px;text-align:center;font:700 1rem system-ui,sans-serif;text-decoration:none;background:#496b5a;color:white;cursor:pointer}a.action{background:#edf3ee;color:#294c3c}ol{padding-left:22px}li{margin:9px 0}[hidden]{display:none!important}.hint{padding:12px;border-radius:12px;background:#f2f5f0}.workspace-iphone-guide .mark{width:48px;height:48px}.workspace-iphone-guide h1{font-size:1.4rem;margin:14px 0 8px}.shiloh-ios-share-example{box-sizing:content-box;width:28px;height:28px;padding:5px;border:2px solid #a33a32;border-radius:50%;vertical-align:middle;margin-right:8px;color:#20322b}</style></head><body><main><article><img class="mark" src="${ICON_URLS[0]}" alt=""><h1 data-workspace-install-title>Install Shiloh Workspace</h1><p data-workspace-install-intro>Keep the staff workspace one tap away. You can install it before signing in.</p><button type="button" data-workspace-install-doorway>Show install steps</button><p class="hint" data-workspace-install-status role="status">Open this page in Chrome on your Samsung to install the app. If you are in the Google app, tap its menu and choose Open in Chrome.</p><div data-workspace-install-steps><div data-workspace-android-steps><ol><li>Open this page in Chrome, using <strong>Open in Chrome</strong> from the Google app menu if needed.</li><li>In Chrome, tap the <strong>⋮</strong> menu and choose <strong>Install app</strong> when available.</li><li>Open <strong>Shiloh Workspace</strong> from your Home Screen, then sign in.</li></ol><p>If Chrome does not offer Install app, keep this page open and check again after it finishes loading.</p></div><div data-workspace-ios-steps hidden><p>You won’t find it in the App Store. Add it from Safari or Chrome.</p>${workspaceIosBrowserGuideMarkup()}</div></div><a class="action" href="/calendar/staff">Already installed? Sign in</a></article></main></body></html>`;
}

function augmentWorkspacePwaCsp(value) {
  const original = String(value || '').trim();
  if (!original) return original;
  const additions = [];
  if (!/(?:^|;)\s*manifest-src\s+/i.test(original)) additions.push("manifest-src 'self'");
  if (!/(?:^|;)\s*worker-src\s+/i.test(original)) additions.push("worker-src 'self'");
  if (!additions.length) return original;
  return `${original.replace(/;?\s*$/, ';')} ${additions.join('; ')};`;
}

function workspacePwaOfflineDocument() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#17382d"><title>Shiloh — connection required</title><style>*{box-sizing:border-box}body{margin:0;background:#f7f5ef;color:#20322b;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.offline-shell{min-height:100vh;display:grid;place-items:center;padding:24px}.offline-card{width:min(440px,100%);padding:24px;border:1px solid #dfe5df;border-radius:18px;background:#fffdf9;box-shadow:0 8px 28px rgba(32,50,43,.08)}h1{margin:0 0 10px;font-size:1.5rem}p{margin:0 0 18px;color:#6c7d75;line-height:1.5}.retry{min-height:44px;border:1px solid #496b5a;border-radius:999px;padding:10px 16px;background:#496b5a;color:#fff;font:inherit;font-weight:750;cursor:pointer}</style></head><body><main class="offline-shell"><section class="offline-card" data-shiloh-pwa-offline><h1>Shiloh needs a live connection</h1><p>Protected Workspace information is not stored for offline use. Reconnect, then retry to refresh current clinic data and access.</p><button class="retry" type="button" onclick="location.reload()">Retry</button></section></main></body></html>`;
}

function workspaceAlertBookingRequestId(result) {
  const id = result?.bookingRequestId;
  return result?.count === 1 && Array.isArray(result.categories)
    && result.categories.length === 1 && result.categories[0] === 'booking_request'
    && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function workspaceAlertCopy(result, bookingRequestId = workspaceAlertBookingRequestId(result)) {
  const title = 'Shiloh Workspace';
  if (bookingRequestId) {
    const preview = result.bookingRequestPreview;
    if (typeof preview === 'string' && preview.trim() && Array.from(preview).length <= 205 && !/[\p{Cc}\p{Cf}]/u.test(preview)) {
      return { title, body: preview };
    }
  }
  if (result?.count === 1 && Array.isArray(result.categories)
    && result.categories.length === 1 && result.categories[0] === 'booking_request') {
    return { title: 'New booking request', body: 'Open Workspace to review.', bookingRequestQueue: true };
  }
  const fallback = { title, body: 'Open Workspace to review updates.' };
  if (!Number.isInteger(result?.count) || result.count < 1 || !Array.isArray(result.categories)) return fallback;
  const labels = { booking_request:'Booking request update', planning:'Appointment planning update', handoff:'Reception update' };
  const categories = [...new Set(result.categories)];
  if (!categories.length || categories.some(key => !Object.prototype.hasOwnProperty.call(labels, key))) return fallback;
  return { title, body: categories.map(key => labels[key]).join('. ') + '. Open Workspace to review.' };
}

const WORKSPACE_ALERT_TAG = 'shiloh-workspace-attention';
const ALERT_OUTCOMES = {
  "preview": "Detailed preview shown",
  "category": "Category shown",
  "empty": "No pending updates returned",
  "unclassified": "Update could not be classified",
  "timeout": "Preview lookup timed out",
  "unavailable": "Preview lookup unavailable",
  "no_subscription": "No device subscription found"
};

function validAlertDiagnostic(record) {
  return record && typeof record.outcome === 'string' && Object.prototype.hasOwnProperty.call(ALERT_OUTCOMES, record.outcome)
    && typeof record.workerVersion === 'string'
    && /^\d{1,3}\.\d{1,3}\.\d{1,3}-(?:[a-f0-9]{7}|local)$/.test(record.workerVersion);
}

function alertDiagnosticConstants() {
  return `const WORKSPACE_ALERT_TAG=${JSON.stringify(WORKSPACE_ALERT_TAG)};
const ALERT_OUTCOMES=${JSON.stringify(ALERT_OUTCOMES)};
${validAlertDiagnostic.toString()}`;
}

function handoffAlertDiagnostic(destination, record) {
  if (!destination?.url || !validAlertDiagnostic(record)) return;
  const page = new URL(destination.url);
  if (page.origin !== self.location.origin || page.pathname !== '/calendar/workspace') return;
  destination.postMessage({
    type: 'SHILOH_ALERT_OUTCOME',
    outcome: record.outcome,
    workerVersion: record.workerVersion,
  });
}

function createAlertDiagnostic(panel) {
  const links = panel.closest('[data-workspace-navigation-drawer]')?.querySelector('.workspace-links');
  if (!links) return () => {};
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const status = document.createElement('p');
  const unavailable = 'Notification details are unavailable. Open this section while a Workspace alert is on screen or just after tapping it.';
  summary.textContent = 'Notification troubleshooting';
  summary.style.minHeight = '44px';
  summary.style.paddingBlock = '10px';
  details.style.overflowWrap = 'anywhere';
  details.style.fontSize = '0.9rem';
  summary.style.cursor = 'pointer';
  details.hidden = true;
  details.append(summary, status);
  details.dataset.workspaceAlertDiagnostic = '';
  const reportTools = document.querySelector('[data-report-notification-tools]');
  if (reportTools) reportTools.append(details);
  status.setAttribute('role', 'status');
  // One same-tab journey only. Never transfer notification text, IDs or URLs.
  const key = 'shiloh.reportAlert';
  let tapped = null;
  let permitted = false;
  const recent = value => validAlertDiagnostic(value) && Number.isFinite(value.until)
    && value.until > Date.now() && value.until <= Date.now() + 60000;
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (reportTools && raw) {
      const value = JSON.parse(raw);
      if (recent(value)) tapped = value;
    }
  } catch { /* Storage is optional. Displayed alerts still work. */ }
  links.addEventListener('click', event => {
    if (!permitted || !recent(tapped) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[data-workspace-destination="problemReports"]');
    if (link?.href !== location.origin + '/calendar/problem-reports') return;
    try { sessionStorage.setItem(key, JSON.stringify(tapped)); } catch { /* Keep navigation available. */ }
  }, true);
  let read = 0;
  let poll;
  async function refresh() {
    const revision = ++read;
    if (!details.open || details.hidden) return;
    let active = null;
    try {
      const registration = await navigator.serviceWorker?.getRegistration('/calendar/workspace');
      if (registration?.scope === location.origin + '/calendar/') {
        const current = await registration.getNotifications({ tag: WORKSPACE_ALERT_TAG });
        if (current.length === 1) active = current[0].data?.diagnostic;
      }
    } catch { /* Some browsers cannot enumerate displayed notifications. */ }
    if (read !== revision || !details.open || details.hidden) return;
    if (active) tapped = null;
    const record = active || (recent(tapped) ? tapped : null);
    status.textContent = validAlertDiagnostic(record)
      ? ALERT_OUTCOMES[record.outcome] + ' · Worker ' + record.workerVersion
      : unavailable;
  }
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.origin !== location.origin || !event.source || event.source !== navigator.serviceWorker.controller
      || event.data?.type !== 'SHILOH_ALERT_OUTCOME' || !validAlertDiagnostic(event.data)) return;
    tapped = { outcome: event.data.outcome, workerVersion: event.data.workerVersion, until: Date.now() + 60000 };
    refresh();
  });
  addEventListener('pagehide', () => { tapped = null; details.open = false; status.textContent = ''; });
  function watchDisplayedAlert(event) {
    clearInterval(poll);
    ++read;
    if (details.open && !details.hidden && document.visibilityState === 'visible') {
      refresh().then(() => {
        if (event.type === 'toggle' && details.open && !details.hidden) {
          details.scrollIntoView({ block: 'nearest' });
        }
      });
      poll = setInterval(refresh, 2000);
    } else {
      status.textContent = '';
    }
  }
  details.addEventListener('toggle', watchDisplayedAlert);
  document.addEventListener('visibilitychange', watchDisplayedAlert);
  return function setAllowed(allowed) {
    permitted = allowed;
    details.hidden = !allowed || !reportTools;
    if (!allowed) { tapped = null; details.open = false; status.textContent = ''; }
    else refresh();
  };
}

function workspacePwaServiceWorkerScript() {
  const iconUrls = JSON.stringify(ICON_URLS);
  const offline = JSON.stringify(workspacePwaOfflineDocument());
  const script = `'use strict';\nconst APP_RELEASE=${JSON.stringify(APP_RELEASE)};\nconst CACHE_NAME=${JSON.stringify(STATIC_CACHE_NAME)};\nconst CACHE_PREFIX=${JSON.stringify(STATIC_CACHE_PREFIX)};\nconst STATIC_URLS=${iconUrls};\nconst OFFLINE_HTML=${offline};\nself.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.addAll(STATIC_URLS)));});\nself.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith(CACHE_PREFIX)&&key!==CACHE_NAME).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));});\nself.addEventListener('message',event=>{if(event.data&&event.data.type==='SHILOH_ACTIVATE_UPDATE')self.skipWaiting();});\nself.addEventListener('fetch',event=>{const request=event.request;if(request.method!=='GET')return;const url=new URL(request.url);if(url.origin!==self.location.origin)return;if(STATIC_URLS.includes(url.pathname+url.search)){event.respondWith(caches.open(CACHE_NAME).then(async cache=>(await cache.match(request))||fetch(request)));return;}if(request.mode==='navigate'&&url.pathname.startsWith('/calendar/')){event.respondWith(fetch(request).catch(()=>new Response(OFFLINE_HTML,{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}})));}});\n`;
  // A push wake must display even when a staff session has expired or the network is unavailable.
  // The authenticated preview is limited to the approved booking summary. Every wake has a bounded fallback.
  // Opening Workspace still requires canonical staff authority.
  return script + workspaceBadgeWorkerScript() + `${workspaceAlertBookingRequestId.toString()}
${workspaceAlertCopy.toString()}
${alertDiagnosticConstants()}
${handoffAlertDiagnostic.toString()}
async function workspaceAlertContext(){
const fallback={...workspaceAlertCopy(null),data:{url:'/calendar/workspace'}};
let timer;
const controller=new AbortController();
try{return await Promise.race([(async()=>{
const subscription=await self.registration.pushManager.getSubscription();
if(!subscription)return {...fallback,outcome:'no_subscription'};
const response=await fetch('/calendar/pwa/push/pending',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:subscription.endpoint}),signal:controller.signal});
if(!response.ok)return {...fallback,outcome:'unavailable'};
const result=await response.json();
const bookingRequestId=workspaceAlertBookingRequestId(result);
const {title,body,bookingRequestQueue}=workspaceAlertCopy(result,bookingRequestId);
const data=bookingRequestId?{url:'/calendar/workspace',bookingRequestId}:bookingRequestQueue?{url:'/calendar/workspace',bookingRequestQueue:true}:fallback.data;
const outcome=bookingRequestId && body===result.bookingRequestPreview?'preview':body!==fallback.body?'category':result?.count===0?'empty':'unclassified';
return {title,body,data,outcome};
})(),new Promise(resolve=>{timer=setTimeout(()=>{resolve({...fallback,outcome:'timeout'});controller.abort();},1500);})]);}catch(_error){return {...fallback,outcome:'unavailable'};}finally{clearTimeout(timer);}
}
self.addEventListener('push',event=>{event.waitUntil(workspaceAlertContext().then(({title,body,data,outcome})=>self.registration.showNotification(title,{body,icon:'/calendar/pwa/icon-192.png',tag:WORKSPACE_ALERT_TAG,data:{...data,diagnostic:{outcome,workerVersion:APP_RELEASE}}})));invalidateBadgeCount();event.waitUntil(updateAppBadge());});\nself.addEventListener('notificationclick',event=>{const id=event.notification.data?.bookingRequestId;const url=Number.isSafeInteger(id)&&id>0?'/calendar/workspace?bookingRequest='+id+'#booking-request-'+id:event.notification.data?.bookingRequestQueue===true?'/calendar/workspace#dashboard-attention':'/calendar/workspace';const diagnostic=event.notification.data?.diagnostic;event.notification.close();event.waitUntil(self.clients.openWindow(url).then(destination=>{try{handoffAlertDiagnostic(destination,diagnostic);}catch{/* The destination may already have closed. */}}));});\n`;
}

function workspacePushClientScript() {
  return `\n(()=>{'use strict';${workspaceBadgeClientScript()}const panel=document.querySelector('[data-workspace-notifications]');if(!panel)return;const button=panel.querySelector('[data-workspace-push-toggle]'),status=panel.querySelector('[data-workspace-push-status]');let busy=false,checking=false;
${alertDiagnosticConstants()}
${createAlertDiagnostic.toString()}
const setDiagnosticAllowed=createAlertDiagnostic(panel);
function tell(message){status.textContent=message;}
function paint(enabled,label){button.dataset.enabled=String(enabled);button.setAttribute('aria-checked',String(enabled));button.title=enabled?'Registered for this account. Delivery depends on phone settings. App badge: Dashboard Needs attention count; a new alert requests a dot until refreshed. On iPhone, allow Badges in notification settings. Android uses notification dots; your phone controls the display.':'';button.setAttribute('aria-description',button.title);const state=button.querySelector('[data-workspace-push-state]');if(state)state.textContent=label||(enabled?'On':'Off');const track=button.querySelector('.workspace-switch-track');if(track)track.hidden=Boolean(label);}
function standalone(){return matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;}
function keyBytes(key){const value=String(key||'').replace(/-/g,'+').replace(/_/g,'/');return Uint8Array.from(atob(value.padEnd(Math.ceil(value.length/4)*4,'=')),c=>c.charCodeAt(0));}
async function request(path,options={}){const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),8000);try{return await fetch(path,{...options,signal:controller.signal});}catch(_error){throw Error('Could not check notifications. Refresh Workspace when connected.');}finally{clearTimeout(timer);}}
async function json(response){if(response.status===401||response.status===403){await clearBadge();throw Error(response.status===401?'Sign in to Workspace again to check notifications.':'Workspace notifications are unavailable for this account.');}if(!response.ok)throw Error('Could not check notifications. Refresh Workspace when connected.');return response.json();}
async function config(){return json(await request('/calendar/pwa/push/config',{credentials:'same-origin',cache:'no-store'}));}
async function deviceStatus(endpoint){return json(await request('/calendar/pwa/push/status',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint})}));}
async function post(path,body){const csrf=await request('/calendar/staff-auth/csrf',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});if(!csrf.ok)throw Error('Sign in to Workspace again.');return json(await request('/calendar/pwa/push/'+path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-shiloh-csrf-token':(await csrf.json()).csrfToken},body:JSON.stringify(body)}));}
async function registrationReady(){let timer;try{return await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Refresh Workspace to finish device setup.')),8000);})]);}finally{clearTimeout(timer);}}
async function refresh(message=''){if(busy||checking)return;checking=true;button.disabled=true;paint(false,'Checking');try{const settings=await config();setDiagnosticAllowed(settings.allowed===true);if(!settings.allowed){await clearBadge();panel.hidden=true;paint(false);return;}panel.hidden=false;if(!standalone()){paint(false);tell('Open Shiloh Workspace from your Home Screen to set up notifications.');return;}if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window)){paint(false);tell('Notifications are unavailable here. Update your phone and reopen the app.');return;}if(Notification.permission==='denied'){await clearBadge();paint(false);tell('In phone settings, open Notifications → Shiloh Workspace and allow notifications and Badges.');return;}if(!settings.configured){paint(false);tell('Workspace notifications are temporarily unavailable.');return;}if(Notification.permission!=='granted'){await clearBadge();button.disabled=false;paint(false);tell(message||'Tap Notifications, then allow alerts on this phone.');return;}const registration=await registrationReady();const subscription=await registration.pushManager.getSubscription();const enabled=subscription?((await deviceStatus(subscription.endpoint)).enabled===true):false;button.disabled=false;paint(enabled);if(enabled)refreshBadge();else await clearBadge();tell(message||(enabled?'':subscription?'Tap Notifications to reconnect this device to your account.':'Tap Notifications to turn on alerts on this device.'));}catch(error){setDiagnosticAllowed(false);await clearBadge();panel.hidden=false;paint(false,'Unknown');tell(error.message);}finally{checking=false;}}
button.addEventListener('click',async()=>{if(busy||checking)return;busy=true;button.disabled=true;let failure='';try{const enabling=button.dataset.enabled!=='true';let permission=Notification.permission;if(enabling&&permission==='default')permission=await Notification.requestPermission();if(enabling&&permission!=='granted')throw Error('Notifications were not allowed on this device.');const registration=await registrationReady();let subscription=await registration.pushManager.getSubscription();if(!enabling){await clearBadge();if(subscription){await post('unsubscribe',{endpoint:subscription.endpoint});await subscription.unsubscribe();}}else{const settings=await config();if(!settings.configured||!settings.allowed)throw Error('Workspace notifications are unavailable.');let created=false;if(!subscription){subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(settings.publicKey)});created=true;}try{const result=await post('subscribe',{subscription:subscription.toJSON()});if(!result.enabled)throw Error('Workspace notifications are unavailable.');}catch(error){if(created)await subscription.unsubscribe().catch(()=>{});throw error;}}}catch(error){failure=error.message;}finally{busy=false;refresh(failure);}});refresh();addEventListener('pageshow',()=>refresh());addEventListener('online',()=>refresh());document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});})();`;
}

function workspacePwaClientScript() {
  const iosInstallStyles = JSON.stringify(workspaceIosInstallGuideStyles());
  const iosInstallMarkup = JSON.stringify(workspaceIosInstallGuideMarkup());
  return confirmationClientScript() + `(()=>{'use strict';
const PWA_BASE=${JSON.stringify(PWA_BASE)};
const APP_RELEASE=${JSON.stringify(APP_RELEASE)};
const SW_URL=PWA_BASE+'/sw.js?v=${PWA_VERSION}';
const SESSION_URL='/calendar/staff-auth/session';
const STAFF_ENTRY='/calendar/staff';
const PROTECTED_PREFIXES=['/calendar/workspace','/calendar/clients','/calendar/messages','/calendar/team','/calendar/services','/calendar/reports','/calendar/clinic-hours','/calendar/read-only','/calendar/book','/calendar/operations'];
const IOS_INSTALL_PATHS=['/calendar/workspace','/calendar/read-only'];
const INSTALL_DISMISS_KEY='shiloh-ios-install-dismissed-v1';
const IOS_INSTALL_STYLES=${iosInstallStyles};
const IOS_INSTALL_MARKUP=${iosInstallMarkup};
${renderIphoneInstallGuide.toString()}
${bindWorkspaceIosInstallBrowser.toString()}
let revalidating=false,lastRevalidation=0,reloadingForUpdate=false,deferredInstallPrompt=null,appRegistration=null,updateTimer=null,checkingUpdate=false,lastUpdateCheck=0;
function standalone(){return (window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||window.navigator.standalone===true;}
function iosDevice(){const ua=String(window.navigator.userAgent||'');return /iPhone|iPad|iPod/i.test(ua)||(window.navigator.platform==='MacIntel'&&Number(window.navigator.maxTouchPoints||0)>1);}
function iosBrowser(){const ua=String(navigator.userAgent||'');return /CriOS/i.test(ua)?'chrome':/Safari/i.test(ua)&&!/(GSA|FxiOS|EdgiOS|OPiOS|DuckDuckGo)/i.test(ua)?'safari':'';}
function androidDevice(){return /Android/i.test(String(window.navigator.userAgent||''));}
function protectedPath(){return PROTECTED_PREFIXES.some(prefix=>location.pathname===prefix||location.pathname.startsWith(prefix+'/'));}
function removeInstallCard(selector){const node=document.querySelector(selector);if(node)node.remove();}
function installDismissed(){try{return sessionStorage.getItem(INSTALL_DISMISS_KEY)==='1';}catch(_error){return false;}}
function dismissInstallGuidance(){try{sessionStorage.setItem(INSTALL_DISMISS_KEY,'1');}catch(_error){}removeInstallCard('[data-shiloh-ios-install]');}
function installGuidanceEligible(){return iosDevice()&&!standalone()&&IOS_INSTALL_PATHS.includes(location.pathname)&&!installDismissed();}
function installGuidance(){if(!installGuidanceEligible()){removeInstallCard('[data-shiloh-ios-install]');return;}if(document.querySelector('[data-shiloh-ios-install]'))return;const container=document.createElement('div');container.innerHTML='<style>'+IOS_INSTALL_STYLES+'</style>'+IOS_INSTALL_MARKUP;const host=container.querySelector('[data-shiloh-ios-install]');const style=container.querySelector('style');const layer=host.querySelector('[data-shiloh-ios-install-layer]');const opener=host.querySelector('[data-shiloh-ios-install-open]');const closeButtons=host.querySelectorAll('[data-shiloh-ios-install-close]');const dismissButtons=host.querySelectorAll('[data-shiloh-ios-install-dismiss]');function setOpen(open){layer.hidden=!open;opener.setAttribute('aria-expanded',String(open));if(open){const close=host.querySelector('.shiloh-ios-close');if(close)close.focus();}else opener.focus();}opener.addEventListener('click',()=>setOpen(true));closeButtons.forEach(button=>button.addEventListener('click',()=>setOpen(false)));dismissButtons.forEach(button=>button.addEventListener('click',dismissInstallGuidance));host.addEventListener('keydown',event=>{if(event.key==='Escape'&&!layer.hidden){event.preventDefault();setOpen(false);}});host.prepend(style);document.body.appendChild(host);bindWorkspaceIosInstallBrowser(host,iosBrowser());}
function installAction(){if(!androidDevice()||standalone()||!deferredInstallPrompt){removeInstallCard('[data-shiloh-browser-install]');return;}if(document.querySelector('[data-workspace-install-doorway]'))return;let card=document.querySelector('[data-shiloh-browser-install]');if(card)return;card=document.createElement('section');card.setAttribute('data-shiloh-browser-install','');card.setAttribute('role','note');card.style.cssText='box-sizing:border-box;margin:14px auto 0;width:min(calc(100% - 28px),680px);padding:16px 18px 16px 44px;border:1px solid #cfdad3;border-radius:16px;background:#f4f8f5;color:#20322b;box-shadow:0 6px 20px rgba(20,45,35,.08);font:400 .94rem/1.45 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';const eyebrow=document.createElement('div');eyebrow.textContent='INSTALL SHILOH WORKSPACE';eyebrow.style.cssText='margin-bottom:5px;color:#496b5a;font-size:.72rem;font-weight:800;letter-spacing:.12em';const title=document.createElement('strong');title.textContent='Install Shiloh Workspace on this Android phone';title.style.cssText='display:block;margin-bottom:8px;font-size:1.05rem';const button=document.createElement('button');button.type='button';button.textContent='Install Shiloh Workspace';button.style.cssText='min-height:44px;border:1px solid #496b5a;border-radius:999px;padding:9px 15px;background:#496b5a;color:#fff;font:700 .9rem/1.2 system-ui,sans-serif;cursor:pointer';button.addEventListener('click',async()=>{const prompt=deferredInstallPrompt;if(!prompt)return;deferredInstallPrompt=null;removeInstallCard('[data-shiloh-browser-install]');await prompt.prompt();const choice=await prompt.userChoice.catch(()=>null);if(choice&&choice.outcome!=='accepted')deferredInstallPrompt=prompt;installAction();});card.append(eyebrow,title,button);const target=document.body.firstElementChild;document.body.insertBefore(card,target||null);}
function installDoorway(){const button=document.querySelector('[data-workspace-install-doorway]');if(!button)return;const status=document.querySelector('[data-workspace-install-status]');if(standalone()){button.hidden=true;status.textContent='Shiloh Workspace is installed. Open it from your Home Screen to sign in.';return;}if(iosDevice()){document.body.classList.add('workspace-iphone-guide');button.hidden=true;status.hidden=true;const intro=document.querySelector('[data-workspace-install-intro]');if(intro)intro.hidden=true;document.querySelector('[data-workspace-install-title]').textContent='Add Shiloh Workspace to your iPhone.';document.querySelector('[data-workspace-android-steps]').hidden=true;document.querySelector('[data-workspace-ios-steps]').hidden=false;status.textContent='Use the steps for Safari or Chrome below.';const guide=document.querySelector('[data-workspace-ios-guide]');if(!guide.dataset.ready){bindWorkspaceIosInstallBrowser(guide,iosBrowser());guide.dataset.ready='true';}}button.textContent=iosDevice()?'Show iPhone steps':deferredInstallPrompt?'Install Shiloh Workspace':'Show install steps';if(button.dataset.ready)return;button.dataset.ready='true';button.addEventListener('click',async()=>{if(!deferredInstallPrompt){document.querySelector('[data-workspace-install-steps]').scrollIntoView({behavior:'smooth',block:'center'});return;}const prompt=deferredInstallPrompt;deferredInstallPrompt=null;button.textContent='Show install steps';await prompt.prompt();const choice=await prompt.userChoice.catch(()=>null);if(choice&&choice.outcome==='accepted'){status.textContent='Installed. Open Shiloh Workspace from your Home Screen to sign in.';button.hidden=true;}else{status.textContent='If the install did not complete, use Chrome’s menu and choose Install app when available.';}});}
function banner(){let node=document.querySelector('[data-shiloh-pwa-status]');if(node)return node;node=document.createElement('div');node.setAttribute('data-shiloh-pwa-status','');node.setAttribute('role','status');node.setAttribute('aria-live','polite');node.hidden=true;node.style.cssText='position:fixed;left:50%;bottom:max(14px,env(safe-area-inset-bottom));z-index:120;max-width:min(92vw,520px);transform:translateX(-50%);padding:10px 12px;border:1px solid #dfe5df;border-radius:12px;background:#fffdf9;color:#20322b;box-shadow:0 8px 26px rgba(20,45,35,.18);font:700 .78rem/1.35 system-ui,sans-serif;text-align:center';document.body.appendChild(node);return node;}
function status(message,action){const node=banner();node.textContent='';if(!message){node.hidden=true;return;}node.hidden=false;node.append(document.createTextNode(message));if(action){const button=document.createElement('button');button.type='button';button.textContent=action.label;button.style.cssText='margin-left:8px;border:1px solid #496b5a;border-radius:999px;padding:5px 9px;background:#496b5a;color:#fff;font:inherit;cursor:pointer';button.addEventListener('click',action.run);node.appendChild(button);}}
function bookingAlertFragment(){
const match=/^#booking-request-([1-9][0-9]{0,15})$/.exec(location.hash);
return location.hash==='#dashboard-attention'||(match&&Number.isSafeInteger(Number(match[1])))?location.hash:'';
}
function bookingAlertContinuation(){
const key='shiloh-workspace-booking-alert';
const path=location.pathname.replace(/\\/$/,'');
const query=new URLSearchParams(location.search);
try{
  if(path===STAFF_ENTRY){
    const reason=query.get('reason');
    if(reason==='logout')sessionStorage.removeItem(key);
    const fragment=bookingAlertFragment();
    if(reason==='session'&&fragment)sessionStorage.setItem(key,JSON.stringify({fragment,expires:Date.now()+15*60*1000}));
  }
  if(path!=='/calendar/workspace')return false;
  const saved=sessionStorage.getItem(key);
  if(!saved)return false;
  sessionStorage.removeItem(key);
  if(query.has('bookingRequest')||location.hash)return false;
  const {fragment,expires}=JSON.parse(saved);
  if(!Number.isFinite(expires)||expires<=Date.now())return false;
  if(fragment==='#dashboard-attention'){
    location.replace('/calendar/workspace#dashboard-attention');
    return false;
  }
  const match=/^#booking-request-([1-9][0-9]{0,15})$/.exec(fragment);
  if(!match||!Number.isSafeInteger(Number(match[1])))return false;
  location.replace('/calendar/workspace?bookingRequest='+match[1]+fragment);
  return true;
}catch(_error){return false;}
}
if(bookingAlertContinuation())return;
function viewerPermitsWorkspace(viewer){return !!(viewer&&typeof viewer==='object'&&(viewer.calendarScope==='own_staff'||viewer.calendarScope==='business_all_staff'));}
async function revalidate(){if(!standalone()||!protectedPath()||revalidating)return;const now=Date.now();if(now-lastRevalidation<15000)return;lastRevalidation=now;revalidating=true;try{const response=await fetch(SESSION_URL,{method:'GET',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});if(response.status===401){location.replace(STAFF_ENTRY+'?reason=session'+(location.pathname==='/calendar/workspace'?bookingAlertFragment():''));return;}if(!response.ok){status('Shiloh could not verify your live session. Retry when connected.');return;}const body=await response.json().catch(()=>({}));if(body.recoveryRequired===true){location.replace(STAFF_ENTRY+'?reason=session'+(location.pathname==='/calendar/workspace'?bookingAlertFragment():''));return;}if(!viewerPermitsWorkspace(body.viewer)){location.replace(STAFF_ENTRY+'?reason=access');return;}status('');}catch(_error){status('Shiloh is offline. Protected Workspace data will refresh only after reconnection.');}finally{revalidating=false;}}
function updateReady(registration,releaseUpdate=false){
if(!registration||!registration.waiting||(!releaseUpdate&&!navigator.serviceWorker.controller))return;
appRegistration=registration;
let node=document.querySelector('[data-workspace-app-update]');
if(node)return;
node=document.createElement('section');node.setAttribute('data-workspace-app-update','');node.setAttribute('role','status');node.setAttribute('aria-live','polite');
const style=document.createElement('style');style.textContent='.workspace-app-update{box-sizing:border-box;position:sticky;top:0;z-index:74;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 14px;margin:12px;padding:10px 12px;border:2px solid #496b5a;border-radius:14px;background:#f4f8f5;color:#20322b;box-shadow:0 6px 22px #142d231c;font:400 .875rem/1.4 system-ui,sans-serif}.workspace-app-update>div{flex:1 1 9rem;min-width:0;overflow-wrap:anywhere}.workspace-app-update strong,.workspace-app-update span{display:block}.workspace-app-update span{margin-top:2px;font-size:.8125rem}.workspace-app-update--after-heading{margin:0 0 12px}.workspace-app-update button{flex:0 0 auto;max-width:100%;min-height:48px;border:0;border-radius:999px;padding:10px 14px;background:#17382d;color:#fff;font:700 .875rem/1.3 system-ui,sans-serif;cursor:pointer}.workspace-app-update button:focus-visible{outline:3px solid #977b4d;outline-offset:3px}.workspace-app-update button:disabled{opacity:.7;cursor:wait}.workspace-app-update [data-workspace-update-error]:empty{display:none}@media(max-width:700px){.workspace-app-update{margin:8px 12px 12px;gap:8px 10px}.workspace-main .workspace-app-update{top:calc(max(8px,env(safe-area-inset-top)) + 56px)}.workspace-main>.workspace-app-update:not(.workspace-app-update--after-heading){margin-top:calc(max(8px,env(safe-area-inset-top)) + 56px)}.workspace-app-update--after-heading{margin:0 0 12px}}';
node.className='workspace-app-update';node.innerHTML='<div><strong>A new Workspace update is ready.</strong><span>Save your work, then update.</span><span data-workspace-update-error></span></div><button type="button" data-workspace-update-action>Update now</button>';
const pageHeading=document.querySelector('.workspace-main .topbar');
if(pageHeading){node.classList.add('workspace-app-update--after-heading');pageHeading.insertAdjacentElement('afterend',node);}
else (document.querySelector('.workspace-main')||document.body).prepend(node);
document.head.appendChild(style);
const button=node.querySelector('button'),error=node.querySelector('[data-workspace-update-error]');
button.addEventListener('click',async()=>{
error.textContent='';
if(navigator.onLine===false){error.textContent='You are offline. Reconnect, then try Update now again.';return;}
if(!window.ShilohConfirm){error.textContent='Finish your work, then refresh Workspace to update.';return;}
if(!(await window.ShilohConfirm({title:'Update Workspace?',copy:'This reloads Workspace. Save any unfinished changes before updating.',cancel:'Keep working',action:'Update now',danger:false,layout:'refresh'})))return;
if(navigator.onLine===false){error.textContent='You are offline. Reconnect, then try Update now again.';return;}
const worker=appRegistration&&appRegistration.waiting;
if(!worker){location.reload();return;}
button.disabled=true;button.textContent='Updating…';reloadingForUpdate=true;
try{worker.postMessage({type:'SHILOH_ACTIVATE_UPDATE'});updateTimer=setTimeout(()=>{reloadingForUpdate=false;button.disabled=false;button.textContent='Update now';error.textContent='The update did not finish. Please try again.';},12000);}catch(_error){reloadingForUpdate=false;button.disabled=false;button.textContent='Update now';error.textContent='The update could not start. Please try again.';}
});
}
async function checkDesktopUpdate(){if(checkingUpdate||navigator.onLine===false||document.visibilityState==='hidden'||Date.now()-lastUpdateCheck<60000)return;checkingUpdate=true;lastUpdateCheck=Date.now();try{const response=await fetch(PWA_BASE+'/version',{cache:'no-store',credentials:'omit'});if(!response.ok)return;const release=await response.json();if(typeof release.version==='string'&&release.version!==APP_RELEASE)updateReady({waiting:{postMessage:()=>location.reload()}},true);}catch(_error){/* Keep the page and update notice available until the connection returns. */}finally{checkingUpdate=false;}}
async function checkAppUpdate(){if(!iosDevice()&&!androidDevice()&&!standalone())return checkDesktopUpdate();if(!appRegistration||checkingUpdate||navigator.onLine===false||document.visibilityState==='hidden')return;if(Date.now()-lastUpdateCheck<60000)return;checkingUpdate=true;lastUpdateCheck=Date.now();try{await appRegistration.update();updateReady(appRegistration);}catch(_error){/* Keep an available update visible through a temporary connection failure. */}finally{checkingUpdate=false;}}
async function register(){if(!iosDevice()&&!androidDevice()&&!standalone()){checkDesktopUpdate();return;}if(!('serviceWorker'in navigator))return;try{const registration=await navigator.serviceWorker.register(SW_URL,{scope:'/calendar/',updateViaCache:'none'});appRegistration=registration;updateReady(registration);registration.addEventListener('updatefound',()=>{const installing=registration.installing;if(!installing)return;installing.addEventListener('statechange',()=>{if(installing.state==='installed'&&navigator.serviceWorker.controller)updateReady(registration);});});navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!reloadingForUpdate)return;clearTimeout(updateTimer);location.reload();});checkAppUpdate();}catch(_error){status('Shiloh app updates are temporarily unavailable. Workspace still requires the live server.');}}
addEventListener('pageshow',checkAppUpdate);addEventListener('online',checkAppUpdate);document.addEventListener('visibilitychange',checkAppUpdate);setInterval(checkAppUpdate,60000);
if(standalone())document.documentElement.dataset.shilohPwaMode='standalone';
addEventListener('beforeinstallprompt',event=>{if(!androidDevice()||standalone())return;event.preventDefault();deferredInstallPrompt=event;removeInstallCard('[data-shiloh-browser-install]');installAction();installDoorway();});
addEventListener('appinstalled',()=>{deferredInstallPrompt=null;removeInstallCard('[data-shiloh-browser-install]');removeInstallCard('[data-shiloh-ios-install]');document.documentElement.dataset.shilohPwaMode='standalone';installDoorway();});
installGuidance();installAction();installDoorway();
addEventListener('offline',()=>status('Shiloh is offline. Protected Workspace data is not available from cache.'));
addEventListener('online',()=>{status('Connection restored. Refreshing Shiloh…');lastRevalidation=0;revalidate();});
addEventListener('pageshow',()=>{installGuidance();installAction();installDoorway();lastRevalidation=0;revalidate();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){installGuidance();installAction();installDoorway();revalidate();}});
register();revalidate();
})();` + workspacePushClientScript() + workspaceAccountSetupScript();
}

module.exports = {
  PWA_VERSION,
  PWA_BASE,
  STATIC_CACHE_PREFIX,
  STATIC_CACHE_NAME,
  ICON_URLS,
  SVG_ICON_URLS,
  workspacePwaManifest,
  workspacePwaIconSvg,
  bindWorkspaceIosInstallBrowser,
  workspaceIosInstallGuideStyles,
  workspaceIosInstallGuideMarkup,
  workspacePwaHeadMarkup,
  decorateWorkspacePwaHtml,
  workspaceInstallPage,
  augmentWorkspacePwaCsp,
  workspacePwaOfflineDocument,
  workspacePwaServiceWorkerScript,
  workspaceAlertCopy,
  workspacePwaClientScript,
};
