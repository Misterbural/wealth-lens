// Security headers added to every response, and the Content-Security-Policy of HTML pages.

import crypto from 'node:crypto';

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

/** Sent over HTTPS only: browsers then refuse plain HTTP on this host for 180 days. */
export const HSTS = 'max-age=15552000';

/** Uploaded images: nothing in them may run or load anything, even opened directly in a tab. */
export const UPLOADED_IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/** CSP hash sources of inline scripts, from their exact text. */
const hashSource = (script) => `'sha256-${crypto.createHash('sha256').update(script).digest('base64')}'`;

/** Text of the inline scripts of one of our own static pages. Never use on HTML that holds user data. */
export function inlineScripts(html) {
  return [...String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs))
    .map(([, , text]) => text);
}

/**
 * Policy of an HTML page: scripts only from this server, plus the listed inline ones.
 * `formAction: false` leaves form targets free (the OAuth consent form redirects to the AI client).
 */
export function pageCsp({ scripts = [], allowScripts = true, formAction = true } = {}) {
  return [
    "default-src 'self'",
    `script-src ${allowScripts ? ["'self'", ...scripts.map(hashSource)].join(' ') : "'none'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    ...(formAction ? ["form-action 'self'"] : []),
  ].join('; ');
}
