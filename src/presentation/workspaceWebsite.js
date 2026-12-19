'use strict';
const { workspaceShellStyles, renderWorkspaceNavigation } = require('./workspaceShell');
const { esc } = require('./websiteEditorial');
const { MORNING_TERMS } = require('../domain/websiteContent');
const { fallback } = require('../domain/websiteNotice');
function noticeEditor(model) {
  if (!model.notice) return '';
  return `<details class="website-card notice-editor" data-notice>
    <summary>Website announcement</summary>
    <p data-live></p>
    <p>The holiday closure stays visible and bookings stay paused. Only the extra announcement changes.</p>
    <form method="post" action="/calendar/website" autocomplete="off">
      <div class="website-fields"><div>
        <label>Announcement title<input required name="title" maxlength="80"></label>
        <label>Message<textarea required name="message" rows="4" maxlength="320"></textarea></label>
        <label class="notice-toggle"><input type="checkbox" name="visible">Show on the website</label>
        <p>Changes stay in this tab until you publish. Leaving discards your draft.</p>
      </div><div>
        <label>Preview placement<select data-placement><option>Home</option><option>Book</option><option>Contact</option></select></label>
        <section class="notice-preview" aria-label="Announcement preview">
          <small data-before></small>
          <div class="notice-sample"><strong>${esc(fallback.title)}</strong><div>${esc(fallback.message)}</div></div>
          <div class="notice-sample" data-sample><strong></strong><div></div></div>
          <small data-after></small>
        </section>
      </div></div>
      <div class="website-actions">
        <button type="button" data-reset-notice>Reset to live</button>
        <button type="button" data-previous hidden>Restore previous version</button>
        <button class="primary" type="button" data-review>Review changes</button>
      </div>
      <div data-confirm hidden><p></p><div class="website-actions">
        <button type="submit" class="primary">Publish</button>
        <button type="button" data-cancel-review>Keep editing</button>
      </div></div>
      <p role="status" data-notice-status></p>
    </form>
  </details>`;
}
function renderWorkspaceWebsite({ model, csrfToken, displayName = '' }) {
  const posts = model.posts || [];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Website · Shiloh Workspace</title><style>body{margin:0;background:#f7f3eb;color:#24352f;font:16px/1.5 system-ui,sans-serif}*{box-sizing:border-box}button,input,textarea,select{font:inherit}a{color:inherit}${workspaceShellStyles()}.website-main{padding:32px;min-width:0}.website-heading{display:flex;align-items:center;min-height:46px}.website-main h1{margin:0;font-size:36px}.website-main h2{font-size:24px}.website-main p{max-width:760px}.website-main label{display:grid;gap:6px;font-weight:700}.website-main input,.website-main textarea,.website-main select{width:100%;padding:12px;border:1px solid #b9c9be;border-radius:10px;background:#fff;color:#24352f;min-height:46px}.website-main textarea{resize:vertical}.website-main button,.website-main .website-button{border:1px solid #294b3e;border-radius:10px;min-height:46px;padding:10px 16px;background:#fff;color:#294b3e;font-weight:750;cursor:pointer;text-decoration:none}.website-main .primary{background:#294b3e;color:white}.website-actions{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0}.website-card{background:white;border:1px solid #dce2dd;border-radius:18px;padding:24px;margin-top:22px}.website-fields{display:grid;grid-template-columns:1fr 1fr;gap:18px}.website-wide{grid-column:1/-1}.website-main [hidden]{display:none!important}.website-main small{font-weight:400;color:#53625c}.website-preview{display:block;margin:16px auto 0;max-width:100%;width:100%;height:760px;border:1px solid #bccbc2;border-radius:12px;background:white}.website-preview.phone{width:390px}.website-main :focus-visible{outline:3px solid #9a7137;outline-offset:3px}.website-main [data-state=error]{color:#882d2d}.website-main button:disabled{opacity:.55;cursor:wait}@media(max-width:700px){.website-main{padding:8px 15px 20px}.website-heading{padding-left:56px}.website-fields{grid-template-columns:1fr}.website-card{padding:18px}.website-main h1{font-size:30px}}
.notice-editor summary{cursor:pointer;font-weight:750;min-height:44px;padding-block:10px}
.notice-editor label{margin:12px 0}
.notice-editor .notice-toggle{display:flex;align-items:center;gap:10px}
.notice-toggle input{width:22px;min-height:24px;height:24px}
.notice-preview{background:#f8f6f0;padding:14px;border-radius:12px}
.notice-sample{padding:12px;margin:10px 0;background:#dce9dd;border-radius:10px;overflow-wrap:anywhere;white-space:pre-line}
.notice-editor [hidden]{display:none}
.notice-editor :is(div,p,label,button){min-width:0;overflow-wrap:anywhere}
@media(max-width:700px){
.website-main .website-heading{position:sticky;top:8px;z-index:5;background:#f7f3eb}
.website-main .website-heading::before{content:"";position:absolute;inset:-8px -15px;background:inherit;z-index:-1}
.website-main :is(input,select,textarea,summary,button){scroll-margin-top:80px}
}
</style></head><body><div class="workspace-frame">${renderWorkspaceNavigation({active:'website',displayName,websiteHref:'/calendar/website',dashboardHref:'/calendar/workspace'})}<main class="workspace-main website-main" data-website-editor data-csrf="${esc(csrfToken)}"><header class="website-heading"><h1>Website</h1></header>${noticeEditor(model)}<p>Share Discover Shiloh episodes and manage the Morning Welcome Offer. Save a draft, preview it, then publish when you’re ready.</p><div class="website-actions"><a class="website-button" href="https://shilohmtc.co.za/discover" target="_blank" rel="noopener">View Discover Shiloh</a><a class="website-button" href="https://shilohmtc.co.za/offers" target="_blank" rel="noopener">View offers</a><button type="button" data-new-episode>New episode</button></div><section class="website-card"><label>Choose an item<select data-post-choice><option value="">Choose an episode or offer</option>${posts.map(p=>`<option value="${esc(p.id)}">${p.kind === 'offer' ? 'Offer' : `Episode ${esc(p.draft.episode)}`} · ${esc(p.draft.title)} · ${p.published ? 'Published / scheduled' : 'Draft'}</option>`).join('')}</select></label></section><form class="website-card" data-editor-form hidden><h2 data-editor-heading>Edit website content</h2><div class="website-fields"><label>Title<input name="title" maxlength="140" required></label><label data-episode-field>Episode number<input name="episode" type="number" min="1" max="9999"></label><label class="website-wide">Short introduction<textarea name="summary" maxlength="280" rows="2" required></textarea><small>Used on Home and the listing page.</small></label><label class="website-wide">Full text<textarea name="body" maxlength="20000" rows="12" required></textarea><small>Leave a blank line between paragraphs.</small></label><label>Image<input type="file" accept="image/jpeg,image/png,image/webp" data-image-upload><small>Choose artwork you have permission to publish. Keep important words in the text as well.</small></label><label>Image description<input name="imageAlt" maxlength="200"><small>Describe the image for someone who cannot see it.</small></label><label>Start showing (South African time)<input name="startsAt" type="datetime-local"><small>Leave blank to show immediately after publishing.</small></label><label>Stop showing (South African time)<input name="endsAt" type="datetime-local"><small>Leave blank for an ongoing item.</small></label></div><input name="imageId" type="hidden"><section data-offer-terms hidden><h3>Morning Welcome Offer conditions</h3><ul>${MORNING_TERMS.map(t=>`<li>${esc(t)}</li>`).join('')}</ul><p>Publishing makes this offer available for qualifying new bookings. Taking it off the website stops new offer bookings; it keeps prices already confirmed for clients.</p></section><div class="website-actions"><button type="submit" class="primary">Save draft</button><button type="button" data-preview>Save &amp; preview</button><button type="button" data-publish>Publish</button><button type="button" data-unpublish>Take off website</button></div><p data-editor-status role="status" aria-live="polite"></p><details data-history><summary>Saved versions</summary><label>Version<select data-history-choice></select></label><button type="button" data-restore>Restore as draft</button></details></form><section class="website-card" data-preview-panel hidden><h2>Preview</h2><div class="website-actions"><button type="button" data-preview-width="phone">Phone</button><button type="button" data-preview-width="desktop">Desktop</button></div><iframe class="website-preview" title="Website content preview" data-preview-frame></iframe></section><script type="application/json" data-website-model>${JSON.stringify({posts,notice:model.notice,fallback}).replace(/</g,'\\u003c')}</script></main></div><script src="/calendar/website/client.js" defer></script></body></html>`;
}
module.exports = { renderWorkspaceWebsite };
