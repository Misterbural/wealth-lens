/**
 * Attend qu'une fonction asynchrone de la page (fetch, caches…) renvoie vrai. page.waitForFunction
 * ne convient pas : la promesse compte pour vraie, il rend donc la main sans attendre la réponse.
 */
export async function waitUntil(page, fn, arg = null, { timeout = 15_000 } = {}) {
  const end = Date.now() + timeout;
  while (!(await page.evaluate(fn, arg))) {
    if (Date.now() > end) throw new Error(`Attente dépassée (${timeout} ms) : ${fn}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
