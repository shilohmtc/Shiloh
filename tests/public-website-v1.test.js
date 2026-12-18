const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  renderHome,
  renderTreatments,
  renderAbout,
  renderContact,
  renderVisit,
  renderPrivacy,
} = require('../src/services/publicWebsite');
const { renderBookingPage } = require('../src/services/publicBookingPageEditorial');

test('contact separates the focused My Shiloh entry from Reception contact details', () => {
  const contact = renderContact();
  const portal = contact.match(/<section class="client-portal" data-my-shiloh-contact-entry>[\s\S]*?<\/section>/)?.[0];
  assert.ok(portal);
  assert.match(portal, /Keep your Shiloh details close/);
  assert.match(portal, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/">Open My Shiloh/);
  assert.doesNotMatch(portal, /Reception|066 239 9138|wa\.me|tel:/);
  assert.equal((contact.match(/066 239 9138/g) || []).length, 1);
  assert.match(contact, /href="tel:\+27662399138">Call Reception/);
  assert.match(contact, /href="https:\/\/wa\.me\/27662399138"[^>]*>WhatsApp Reception/);
  assert.match(contact, /href="mailto:info@shilohmtc.co.za"/);
  assert.doesNotMatch(contact, /BIRTHDAY ON|receive the introduction|Ask on WhatsApp/);
  assert.match(contact, /href="\/book"[^>]*>View services/);
});
const {
  PUBLIC_BRAND_ASSET_VERSION,
  renderSiteHeader,
} = require('../src/services/publicSiteChrome');

const catalogue = [
  {
    id: 101,
    name: 'Deep Tissue Massage',
    category: 'Massage',
    duration: '60 min',
    price: 'R850',
    description: 'Focused therapeutic massage.',
    bookingNote: '',
  },
  {
    id: 202,
    name: 'Signature Pedicure',
    category: 'Pedicures & Foot Care',
    duration: '75 min',
    price: 'R620',
    description: 'Foot care with a polished finish.',
    bookingNote: '',
  },
];

test('public Services renders canonical timing, price and approved description fields without creating booking authority', () => {
  const html = renderTreatments(catalogue);
  assert.match(html, /Deep Tissue Massage/);
  assert.match(html, /60 min/);
  assert.match(html, /R850/);
  assert.match(html, /Pedicures &amp; Foot Care/);
  assert.match(html, /Focused therapeutic massage/);
  assert.match(html, /Foot care with a polished finish/);
  assert.doesNotMatch(html, /wa\.me/);
  assert.doesNotMatch(html, /availability=/);
  assert.match(html, /data-public-treatment-catalogue/);
  assert.match(html, /href="\/book\?service=101#service-101"/);
  assert.match(html, /href="\/book\?service=202#service-202"/);
});

test('public Contact explains the pause without opening a new booking request', () => {
  const html = renderContact();
  assert.doesNotMatch(html, /href="[^"]*\/my-shiloh\/request/);
  assert.match(html, /New bookings are paused for the holidays/);
});

test('Home discovers live categories while Services preserves canonical service IDs into booking', () => {
  const home = renderHome(catalogue);
  const services = renderTreatments(catalogue);

  assert.match(home, /data-public-service-discovery/);
  assert.match(home, /Discover independent food, coffee and local businesses/);
  assert.match(home, /data-public-service-category="Massage"/);
  assert.match(home, /data-public-service-category="Pedicures &amp; Foot Care"/);
  assert.match(home, /Deep Tissue Massage/);
  assert.match(home, /Signature Pedicure/);
  assert.match(home, /href="\/treatments#category-massage"/);
  assert.match(home, /href="\/book#choose-with-shiloh">Not sure\? Ask Shiloh<\/a>/);
  assert.doesNotMatch(home, /href="\/book\?service=101#service-101"/);

  assert.match(services, /data-service-id="101"/);
  assert.match(services, /href="\/book\?service=101#service-101"/);
  assert.match(services, /data-public-category-navigation/);
  assert.match(services, /href="#category-massage"/);
  assert.match(services, /id="category-pedicures-and-foot-care"/);
});

test('service discovery is catalogue-derived and does not create a second availability authority', () => {
  const html = renderHome([
    ...catalogue,
    { id: 303, name: 'Hydrating Facial', category: 'Aesthetic Care', duration: '60 min', price: 'R720' },
    { id: 404, name: 'Brow Shape', category: 'Aesthetic Care', duration: '30 min', price: 'R280' },
  ]);

  assert.match(html, /data-public-service-category="Facials &amp; Skin"/);
  assert.match(html, /2 services/);
  assert.match(html, /Hydrating Facial/);
  assert.match(html, /Brow Shape/);
  assert.doesNotMatch(html, /available today|guaranteed|recommended practitioner/i);
  assert.doesNotMatch(html, /wa\.me/);
});

test('all public pages and booking share complete navigation and accessible landmarks', () => {
  const pages = [
    renderHome(catalogue),
    renderTreatments(catalogue),
    renderAbout(),
    renderContact(),
    renderVisit(),
    renderBookingPage('27836835433', catalogue),
  ];
  for (const html of pages) {
    assert.match(html, /href="\/"[^>]*>Home<\/a>/);
    assert.match(html, /href="\/treatments"[^>]*>Services<\/a>/);
    assert.match(html, /href="\/about"/);
    assert.match(html, /href="\/contact"/);
    assert.match(html, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/"[^>]*>My Shiloh<\/a>|href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/"[^>]*><span>My Shiloh<\/span>/);
    assert.match(html, /href="\/book"/);
    assert.match(html, /id="main-content"/);
    assert.match(html, /Skip to content/);
    assert.match(html, /name="viewport"/);
  }
});


test('public navigation gives returning clients a distinct My Shiloh entry beside the booking update', () => {
  const html = renderSiteHeader('/');
  const clientAt = html.indexOf('href="https://app.shilohmtc.co.za/my-shiloh/"');
  const bookAt = html.indexOf('href="/book"');
  assert.ok(clientAt >= 0);
  assert.ok(bookAt > clientAt);
  assert.match(html, /class="site-client"[^>]*>My Shiloh<\/a>/);
  assert.match(html, /class="site-book"[^>]*>Booking update<\/a>/);
  assert.match(html, /class="mobile-client"[^>]*><span>My Shiloh<\/span><small>My bookings &amp; profile<\/small><\/a>/);
});

test('home includes a clear My Shiloh install and returning-client entry point', () => {
  const html = renderHome(catalogue);
  assert.match(html, /class="client-portal"/);
  assert.match(html, /Keep Shiloh one tap away\./);
  assert.match(html, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/" data-my-shiloh-install-link>Install My Shiloh<\/a>/);
  assert.equal((html.match(/data-my-shiloh-install-link/g) || []).length, 1);
  assert.match(html, /sign in with a WhatsApp code or a saved passkey/);
  assert.doesNotMatch(html, /continue with your Shiloh details/);
  assert.match(html, /Open My Shiloh for the installation steps for your phone/);
  assert.match(html, /existing appointments and your Wallet/i);
});

test('home offers a plain Google Maps review link without ratings or a live feed', () => {
  const html = renderHome(catalogue, { reviewPreview: { place: { rating: 4.9, ratingCount: 87 }, reviews: [{ text: 'Stale review' }] } });
  assert.match(html, /Read reviews on Google Maps/);
  assert.doesNotMatch(html, /Stale review|4\.9|review-card|data-reviews-rail|Loading recent|fetch\('\/reviews\/google'/);
});

test('home and Contact list the approved Heidelberg town-centre businesses', () => {
  const home = renderHome(catalogue);
  const contact = renderContact();

  assert.match(home, /data-public-visit-shiloh/);
  assert.match(home, /Explore the heart of Heidelberg/);
  assert.match(contact, /data-public-town-centre/);
  assert.match(contact, /Great neighbours make life more beautiful/);
  for (const html of [home, contact]) assert.doesNotMatch(html, /Visit Heidelberg|href="\/visit"/);

  for (const html of [home, contact]) {
    assert.match(html, /Grill King Family Restaurant/);
    assert.match(html, /Heidelberg Crown Hotel/);
    assert.match(html, /Platō Coffee/);
    assert.doesNotMatch(html, /opening soon/i);
    assert.doesNotMatch(html, /Burger King/i);
    assert.equal((html.match(/aria-label="Open [^"]+ in Google Maps \(opens in a new tab\)"/g) || []).length, 8);
    assert.equal((html.match(/target="_blank" rel="noopener noreferrer"/g) || []).length >= 8, true);
  }
});

test('home, booking and contact show the holiday notice before their main calls to action', () => {
  for (const [html, hero] of [[renderHome(catalogue), 'Feel cared for'], [renderContact(), 'Call or WhatsApp'], [renderBookingPage('27836835433', catalogue), 'Bookings paused for the holidays']]) {
    assert.equal((html.match(/id="holiday-notice"/g) || []).length, 1);
    const notice = html.match(/<section id="holiday-notice"[\s\S]*?<\/section>/)[0];
    assert.match(notice, /aria-labelledby="holiday-notice-title"/);
    assert.match(notice, /Closed for the holiday season/);
    assert.ok(notice.includes('<p>We’ll share our confirmed reopening date here. Thank you for your support, and happy holidays!</p>'));
    assert.doesNotMatch(notice, /37 Jacobs Street|68 Du Preez Street|January 2027|relocation|moving/i);
    assert.doesNotMatch(notice, /<a\b/);
    assert.ok(html.indexOf(notice) < html.indexOf(hero));
    assert.doesNotMatch(html.replace(notice, ''), /37 Jacobs Street|Plan your visit|Contact &amp; directions/);
  }
  for (const html of [renderAbout(), renderTreatments(catalogue), renderPrivacy()]) {
    assert.match(html, /href="\/contact#holiday-notice"/);
    assert.doesNotMatch(html, /37 Jacobs Street|Plan your visit|Contact &amp; directions/);
  }
});

test('public pages use the clinic name in shared branding and matching search and share titles', () => {
  for (const [html, prefix] of [[renderHome(catalogue), ''], [renderAbout(), 'About | '], [renderBookingPage('27836835433', catalogue), 'Book | ']]) {
    const title = prefix + 'Shiloh Massage Therapy Clinic';
    assert.ok(html.includes(`<title>${title}</title>`));
    assert.ok(html.includes(`<meta property="og:title" content="${title}">`));
    assert.match(html, /class="site-brand-name">Shiloh Massage Therapy Clinic</);
    assert.match(html, /class="site-footer-name">Shiloh Massage Therapy Clinic</);
  }
  const about = renderAbout();
  assert.match(about, /taking care of yourself is a necessity, not a luxury/);
  assert.match(about, /href="\/treatments">Explore our treatments, see our prices/);
  assert.match(about, /href="\/book">Booking update/);
  assert.match(about, /Relax\. Restore\. Rejuvenate\./);
});

test('home leads with the Heidelberg location and shared brand chrome', () => {
  const html = renderHome(catalogue);
  assert.match(html, /<section class="home-hero">[\s\S]*?<div class="eyebrow">In the heart of Heidelberg<\/div>/);
  assert.match(html, /massage and aesthetic services in Heidelberg, Gauteng/);
  assert.doesNotMatch(html, /newly renovated town centre/);
  assert.match(html, /class="site-brand-mark"/);
  assert.match(html, /class="site-footer-mark"/);
  assert.match(html, /Contact Shiloh/);
  assert.match(html, new RegExp(`shiloh-mark-192\\.png\\?v=${PUBLIC_BRAND_ASSET_VERSION}`));
});

test('home uses the approved editorial photography without presenting it as the clinic interior', () => {
  const html = renderHome([
    ...catalogue,
    { id: 303, name: 'Hydrating Facial', category: 'Facials & Skin', duration: '60 min', price: 'R720' },
    { id: 404, name: 'Microneedling', category: 'Advanced Aesthetics', duration: '60 min', price: 'R950' },
    { id: 505, name: 'Permanent Makeup Brows', category: 'Permanent Makeup', duration: '120 min', price: 'R1800' },
    { id: 606, name: 'Manicure', category: 'More Services', duration: '45 min', price: 'R380' },
  ]);
  const assets = [
    'shiloh-editorial-hero-v1.webp',
    'shiloh-editorial-massage-v1.webp',
    'shiloh-editorial-foot-care-v1.webp',
    'shiloh-editorial-facials-v1.webp',
    'shiloh-editorial-advanced-aesthetics-v1.webp',
    'shiloh-editorial-permanent-makeup-v1.webp',
    'shiloh-editorial-more-services-v1.webp',
    'shiloh-editorial-welcome-v1.webp',
    'shiloh-location-courtyard-v1.webp',
  ];

  for (const filename of assets) {
    const filePath = path.join(__dirname, '..', 'public', 'assets', 'website', filename);
    assert.equal(fs.existsSync(filePath), true, `${filename} must exist`);
    assert.ok(fs.statSync(filePath).size < 200_000, `${filename} must stay web-sized`);
    assert.match(html, new RegExp(`/assets/website/${filename.replaceAll('.', '\\.')}`));
  }

  assert.match(html, /Editorial wellness arrangement in Shiloh’s colour palette/);
  assert.match(html, /Editorial massage preparation in Shiloh’s colour palette/);
  assert.match(html, /Editorial foot-care preparation in Shiloh’s colour palette/);
  assert.match(html, /Editorial facial and skincare preparation in Shiloh’s colour palette/);
  assert.match(html, /Editorial advanced aesthetics preparation in Shiloh’s colour palette/);
  assert.match(html, /Editorial permanent makeup tools in Shiloh’s colour palette/);
  assert.match(html, /Editorial self-care arrangement in Shiloh’s colour palette/);
  assert.match(html, /Editorial welcome image inspired by Shiloh’s colour palette/);
  assert.match(html, /\.hero-visual-card\{display:none\}/);
  assert.match(html, /\.category-discovery-grid\{display:flex;flex-wrap:wrap;justify-content:center\}/);
  assert.match(html, /class="site-location-band"/);
  assert.match(html, /href="#holiday-notice"/);
  assert.doesNotMatch(html, /assets\/booking\/(?:treatment-room-side|pedicure-side)\.webp/);
});

test('public website brand assets exactly match the approved installed-app artwork', () => {
  const asset = (...segments) => fs.readFileSync(path.join(__dirname, '..', ...segments));
  const pairs = [
    [['public', 'assets', 'brand', 'shiloh-mark-192.png'], ['public', 'assets', 'pwa', 'shiloh-pwa-192.png']],
    [['public', 'assets', 'brand', 'shiloh-mark-512.png'], ['public', 'assets', 'pwa', 'shiloh-pwa-512.png']],
    [['public', 'assets', 'brand', 'shiloh-mark-maskable-512.png'], ['public', 'assets', 'pwa', 'shiloh-pwa-maskable-512.png']],
    [['public', 'assets', 'brand', 'shiloh-apple-touch-180.png'], ['public', 'assets', 'pwa', 'shiloh-apple-touch-180.png']],
  ];
  for (const [publicAsset, approvedAsset] of pairs) {
    assert.deepEqual(asset(...publicAsset), asset(...approvedAsset), publicAsset.join('/'));
  }
});

test('legacy Visit rendering uses Contact while retained assistant sources stay unchanged', () => {
  const visit = renderVisit();
  const guide = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'config', 'heidelbergGuide.js'),
    'utf8',
  );

  assert.equal(visit, renderContact());
  assert.doesNotMatch(visit, /Heidelberg Lodge|Suikerbosrand Guesthouse|Picanha Guesthouse/);
  assert.doesNotMatch(visit, /Hello Heidelberg/i);
  assert.doesNotMatch(guide, /Hello Heidelberg/i);
});

test('public website gives clients a direct My Shiloh install entry without creating a second app', () => {
  const home = renderHome(catalogue);
  assert.match(home, /data-my-shiloh-install-entry/);
  assert.match(home, /data-my-shiloh-install-link/);
  assert.match(home, />Install My Shiloh<\/a>/);
  assert.match(home, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/" data-my-shiloh-install-link/);
  assert.match(home, /No App Store download required/);
});

test('public pages include search and sharing metadata', () => {
  for (const html of [
    renderHome(catalogue),
    renderTreatments(catalogue),
    renderAbout(),
    renderContact(),
  ]) {
    assert.match(html, /rel="canonical" href="https:\/\/shilohmtc\.co\.za/);
    assert.match(html, /property="og:title"/);
    assert.match(html, /name="description"/);
  }
});

test('homepage publishes the approved Meta ownership tag exactly once in its initial HTML head', () => {
  const tag = '<meta name="facebook-domain-verification" content="sy5n6aq2lojvyq0it8eoukz4d43qsy" />';
  for (const html of [renderHome(catalogue), renderHome([])]) {
    const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
    assert.equal(head.split(tag).length - 1, 1);
    assert.equal((html.match(/<meta\b[^>]*name="facebook-domain-verification"[^>]*>/g) || []).length, 1);
    assert.doesNotMatch(html.slice(html.indexOf('</head>')), /facebook-domain-verification/);
  }
  for (const html of [renderTreatments(catalogue), renderAbout(), renderContact(), renderVisit(), renderPrivacy(), renderBookingPage(catalogue)]) {
    assert.doesNotMatch(html, /facebook-domain-verification/);
  }
});

test('public privacy policy is accessible, specific to Shiloh, and linked site-wide', () => {
  const privacy = renderPrivacy();
  assert.match(privacy, /<h1>Your information, handled with care\.<\/h1>/);
  assert.match(privacy, /Meta and WhatsApp/);
  assert.match(privacy, /OpenAI/);
  assert.match(privacy, /outside South Africa/);
  assert.match(privacy, /policies\.google\.com\/terms/);
  assert.match(privacy, /policies\.google\.com\/privacy/);
  assert.match(privacy, /2 November 2026/);
  assert.match(privacy, /assisted responses in My Shiloh/);
  assert.match(privacy, /Google for optional business profile services/);
  assert.doesNotMatch(privacy, /WhatsApp assistant|Google for calendar operations/);
  assert.match(privacy, /rel="canonical" href="https:\/\/shilohmtc\.co\.za\/privacy"/);
  assert.match(renderHome(catalogue), /href="\/privacy">Privacy policy<\/a>/);

  assert.equal(renderVisit(), renderContact());

  const websiteRoute = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'routes', 'publicWebsite.js'),
    'utf8',
  );
  assert.match(websiteRoute, /router\.get\('\/privacy'/);
  assert.match(websiteRoute, /router\.get\('\/reviews\/google'/);
});

test('routing reuses canonical catalogue and leaves /book and /health intact', () => {
  const websiteRoute = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'routes', 'publicWebsite.js'),
    'utf8',
  );
  const bookRoute = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'book.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.match(websiteRoute, /getPublicServiceCatalogue/);
  assert.match(bookRoute, /router\.get\('\/book'/);
  assert.match(bookRoute, /renderBookingPage\(number, catalogue \|\| \[\], req\.query\.service, \{/);
  assert.match(bookRoute, /bookableIds: new Set\(bookable\.map/);
  assert.match(app, /publicWebsiteRoutes/);
  assert.match(app, /app\.get\("\/health"/);
  assert.match(app, /app\.use\("\/assets\/website", express\.static/);
  assert.doesNotMatch(websiteRoute, /INSERT|UPDATE|DELETE|pool\.query/);
});

test('public presentation escapes canonical catalogue text', () => {
  const html = renderTreatments([
    {
      ...catalogue[0],
      name: '<script>alert(1)</script>',
      category: 'Massage & Care',
      description: '<img src=x onerror=alert(2)>',
    },
  ]);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.match(html, /data-service-id="101"/);
  assert.match(html, /<h2>Massage<\/h2>/);
});

test('public surfaces preserve approved descriptions while keeping booking notes private', () => {
  const riskyCatalogue = [
    {
      id: 303,
      name: 'Neo Pelvic Therapy',
      category: 'Massage Treatments',
      duration: '30 min',
      price: 'R500',
      description: 'Clinical therapeutic care for pain recovery.',
      bookingNote: 'Medical review required.',
    },
  ];

  const home = renderHome(riskyCatalogue);
  const services = renderTreatments(riskyCatalogue);
  const booking = renderBookingPage('27836835433', riskyCatalogue);

  assert.doesNotMatch(home, /Clinical therapeutic care for pain recovery/);
  assert.match(services, /Clinical therapeutic care for pain recovery/);
  assert.match(booking, /Clinical therapeutic care for pain recovery/);

  for (const html of [home, services, booking, renderAbout(), renderContact(), renderPrivacy()]) {
    assert.doesNotMatch(html, /Medical review required/i);
    assert.doesNotMatch(html, /inside-shiloh-signature\.png/);
  }

  assert.match(services, /Neo Pelvic Session/);
  assert.match(services, /Body &amp; Wellness/);
  assert.match(booking, /Neo Pelvic Session/);
  assert.match(booking, /Shiloh Massage Therapy Clinic/);
});

test('both public menus offer staff the existing Workspace install doorway', () => {
  const html = renderSiteHeader('/');
  const link = 'href="https://app.shilohmtc.co.za/calendar/pwa/install">Staff Workspace</a>';
  assert.equal(html.split(link).length - 1, 2);
  assert.doesNotMatch(html, /href="[^"]*calendar\/workspace/);
  assert.match(html, /class="site-client"[^>]*>My Shiloh<\/a>/);
  assert.match(html, /class="site-book"[^>]*>Booking update<\/a>/);
});


test('public pages retain app navigation without the repeated app banner', () => {
  for (const html of [renderHome(catalogue), renderContact(), renderAbout(), renderPrivacy()]) {
    assert.doesNotMatch(html, /<aside class="welcome-offer"/);
    assert.match(html, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/"/);
    const footer = html.match(/<footer[\s\S]*?<\/footer>/)[0];
    assert.doesNotMatch(footer, /37 Jacobs Street/);
    assert.match(html, /href="(?:\/contact)?#holiday-notice"/);
  }
});

test('public sitemap includes published stories while robots stays independent of database access', async t => {
  const express = require('express');
  const app = express();
  const { canonicalHostRedirect } = require('../src/middleware/canonicalHostRedirect');
  app.use(canonicalHostRedirect);
  app.use(require('../src/routes/publicWebsite').createPublicWebsiteRouter({ contentService: { publicPosts:async()=>[{kind:'episode',slug:'no-two-bodies-are-the-same'}] } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const robots = await fetch(`${origin}/robots.txt`);
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get('content-type'), /text\/plain/);
  assert.match(await robots.text(), /Sitemap: https:\/\/shilohmtc\.co\.za\/sitemap\.xml/);
  const legacyVisit = await fetch(`${origin}/visit?from=old-link`, { redirect: 'manual' });
  assert.equal(legacyVisit.status, 301);
  assert.equal(legacyVisit.headers.get('location'), '/contact');
  const sitemap = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type'), /application\/xml/);
  const xml = await sitemap.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.deepEqual(urls, ['/', '/treatments', '/about', '/contact', '/privacy', '/book', '/discover', '/offers', '/discover/no-two-bodies-are-the-same'].map(path => `https://shilohmtc.co.za${path}`));
  assert.doesNotMatch(urls.join(' '), /my-shiloh|calendar|forms|payments|\?/);
  assert.doesNotMatch(xml, /<lastmod>/);
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    const response = await fetch(`${origin}${path}`, { headers: { 'x-forwarded-host': 'app.shilohmtc.co.za' }, redirect: 'manual' });
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), `https://shilohmtc.co.za${path}`);
    const head = await fetch(`${origin}${path}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  }
});

test('paused public booking preserves service details and hides every booking handoff', () => {
  const book = renderBookingPage('27836835433', catalogue, 101);
  assert.match(book, /Bookings paused for the holidays/);
  assert.match(book, /id="service-101"/);
  assert.match(book, /Focused therapeutic massage/);
  assert.match(book, /R850/);
  assert.match(book, /href="https:\/\/app\.shilohmtc\.co\.za\/my-shiloh\/">Open My Shiloh/);
  assert.match(book, /class="mobile-book" href="#holiday-notice"/);
  for (const html of [book, renderHome(catalogue), renderTreatments(catalogue), renderContact(), renderAbout()]) {
    assert.doesNotMatch(html, /href="[^"]*\/my-shiloh\/(?:book|request)|Book this service|find an eligible practitioner and an available time|37 Jacobs Street|68 Du Preez Street/);
  }
});
