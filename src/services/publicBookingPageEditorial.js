const base = require('./publicBookingPage');
const { APP_ORIGIN, PUBLIC_SITE_ORIGIN } = require('../config/publicOrigins');
const { PUBLIC_BOOKINGS_PAUSED, PUBLIC_CHROME_CSS, renderSiteHeader, renderHolidayNotice, renderSiteFooter } = require('./publicSiteChrome');

function renderBookingPage(number, catalogue = [], selectedServiceId = '', options = {}) {
  let html = base.renderBookingPage(number, catalogue, selectedServiceId, { bookingsPaused: PUBLIC_BOOKINGS_PAUSED, appOrigin: APP_ORIGIN, ...options });
  const canonical = `${PUBLIC_SITE_ORIGIN}/book`;
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  const description = html.match(/<meta name="description" content="([^"]*)">/)[1];
  html = html.replace('</head>', `<link rel="canonical" href="${canonical}"><meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${PUBLIC_SITE_ORIGIN}/assets/brand/shiloh-logo-full.jpg"></head>`);

  html = html.replace('<body>', () => `<body>${renderSiteHeader('/book')}${renderHolidayNotice(options.notice)}`);
  html = html.replace('<main>', '<main id="main-content">');
  html = html.replace(/<footer class="footer">[\s\S]*?<\/footer>/, renderSiteFooter('/book'));

  const oldGallery = /<section class="clinic-gallery"[\s\S]*?<\/section>/;
  html = html.replace(oldGallery, '');

  const descriptionCss = `
.service-card{scroll-margin-top:8rem}
.service-card .service-description{margin:8px 0 0;color:var(--muted);font-size:13px;line-height:1.55}
`;
  html = html.replace('</style>', `${PUBLIC_CHROME_CSS}${descriptionCss}</style>`);
  return html;
}

module.exports = { ...base, renderBookingPage };
