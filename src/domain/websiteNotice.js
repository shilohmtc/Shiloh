'use strict';
const { WebsiteContentError } = require('./websiteContent');
const fallback = Object.freeze({
  title: 'Closed for the holiday season',
  message: 'We’ll share our confirmed reopening date here. Thank you for your support, and happy holidays!',
  visible: true,
});
function normalizeNotice(value) {
  const invalid = () => { throw new WebsiteContentError('WEBSITE_NOTICE_INVALID','Enter a title and message within the limits using plain text.'); };
  if (!value || typeof value.visible !== 'boolean' || Object.keys(value).some(k=>!['title','message','visible'].includes(k))) invalid();
  function text(input, limit) {
    if (typeof input !== 'string' || !input.trim() || input.length > limit || /[<>\u0000-\u0008\u000b-\u001f\u007f]/.test(input)) invalid();
    return input.trim();
  }
  return { title:text(value.title,80), message:text(value.message,320), visible:value.visible };
}
function publishedNotice(document) {
  try { return normalizeNotice(document); } catch { return fallback; }
}
module.exports = { fallback, normalizeNotice, publishedNotice };
