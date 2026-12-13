import type { Cookie, WebContents } from 'electron';
import type { ProofAuthSelection } from '../../../packages/contracts/src/proof-auth.ts';

export function proofSelection(raw: unknown): ProofAuthSelection {
  const selection = raw as ProofAuthSelection;
  const id = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,119}$/.test(value);
  const names = (items: unknown) =>
    Array.isArray(items) &&
    items.length <= 16 &&
    items.every(
      (item) =>
        typeof item === 'string' && item.length > 0 && item.length <= 120 && item.trim() === item,
    ) &&
    new Set(items).size === items.length;
  const validOrigin =
    typeof selection?.origin === 'string' &&
    /^http:\/\/(?:127\.0\.0\.[12]|localhost):[1-9][0-9]{3,4}$/.test(selection.origin) &&
    Number(new URL(selection.origin).port) >= 1024;
  if (
    !selection ||
    Object.keys(selection).length !== 11 ||
    !validOrigin ||
    ![selection.sessionId, selection.projectId, selection.bindingId, selection.scenarioId].every(
      id,
    ) ||
    ![selection.scenarioRevision, selection.copyGeneration].every(
      (i) => Number.isSafeInteger(i) && i > 0,
    ) ||
    typeof selection.signedInText !== 'string' ||
    !selection.signedInText.trim() ||
    selection.signedInText.length > 128 ||
    ![selection.cookies, selection.localStorage, selection.indexedDB].every(names) ||
    (!selection.cookies.length && !selection.localStorage.length && !selection.indexedDB.length)
  )
    throw new Error('Invalid test sign-in selection');
  return selection;
}

function cookieForOrigin(cookie: Cookie, host: string, now: number) {
  const sameSite = {
    strict: 'Strict',
    lax: 'Lax',
    unspecified: 'Lax',
    no_restriction: 'None',
  } as const;
  if (
    !cookie.domain ||
    cookie.domain.replace(/^\./, '') !== host ||
    typeof cookie.hostOnly !== 'boolean' ||
    typeof cookie.secure !== 'boolean' ||
    typeof cookie.httpOnly !== 'boolean' ||
    !cookie.path?.startsWith('/') ||
    !sameSite[cookie.sameSite] ||
    (!cookie.session && (!cookie.expirationDate || cookie.expirationDate * 1000 <= now))
  )
    throw new Error('Invalid test cookie');
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.hostOnly ? host : '.' + host,
    path: cookie.path,
    expires: cookie.session ? -1 : cookie.expirationDate,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: sameSite[cookie.sameSite],
  };
}

async function readSelectedOrigin({
  origin,
  localStorage: keys,
  indexedDB: names,
}: Pick<ProofAuthSelection, 'origin' | 'localStorage' | 'indexedDB'>) {
  const unavailable = () => {
    throw new Error('Test storage unavailable');
  };
  if (location.origin !== origin || window !== window.top) unavailable();
  const request = <T>(req: IDBRequest<T>) =>
    new Promise<T>((ok, fail) => {
      req.onsuccess = () => ok(req.result);
      req.onerror = () => fail(new Error());
    });
  function keyPath(path: string | string[] | null) {
    return Array.isArray(path) ? { keyPathArray: path } : path === null ? {} : { keyPath: path };
  }
  function plain(value: unknown) {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    )
      return;
    if (
      typeof value !== 'object' ||
      !value ||
      (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)
    )
      return unavailable();
    for (const v of Object.values(value)) plain(v);
  }
  const local = keys.map((name) => ({ name, value: localStorage.getItem(name) ?? unavailable() }));
  const databases = [];
  for (const name of names) {
    const open = indexedDB.open(name);
    open.onupgradeneeded = () => open.transaction?.abort();
    const db = await request(open);
    try {
      const stores = [];
      for (const id of db.objectStoreNames) {
        const store = db.transaction(id, 'readonly').objectStore(id);
        const indexes = Array.from(store.indexNames, (item) => {
          const index = store.index(item);
          return {
            name: item,
            ...keyPath(index.keyPath),
            multiEntry: index.multiEntry,
            unique: index.unique,
          };
        });
        const [keys, values] = await Promise.all([
          request(store.getAllKeys(undefined, 1025)),
          request(store.getAll(undefined, 1025)),
        ]);
        if (keys.length > 1024 || keys.length !== values.length) unavailable();
        const records = values.map((value: unknown, i) => {
          plain(value);
          if (store.keyPath !== null) return { value };
          const key = keys[i];
          plain(key);
          return { key, value };
        });
        stores.push({
          name: id,
          ...keyPath(store.keyPath),
          autoIncrement: store.autoIncrement,
          indexes,
          records,
        });
      }
      databases.push({ name, version: db.version, stores });
    } finally {
      db.close();
    }
  }
  const state = JSON.stringify({
    origin,
    localStorage: local,
    ...(names.length ? { indexedDB: databases } : {}),
  });
  if (state.length > 1024 * 1024 || location.origin !== origin) unavailable();
  return state;
}

export async function selectedTestState(
  contents: WebContents,
  selection: ProofAuthSelection,
  now: () => number,
) {
  const { origin, localStorage, indexedDB } = selection;
  const hostname = new URL(origin).hostname;
  const cookies = [];
  for (const name of selection.cookies) {
    const found = await contents.session.cookies.get({ domain: hostname, name });
    const scoped = found.filter(
      (cookie) => cookie.name === name && cookie.domain?.replace(/^\./, '') === hostname,
    );
    if (!scoped.length) throw new Error('Missing test cookie');
    cookies.push(...scoped.map((cookie) => cookieForOrigin(cookie, hostname, now())));
  }
  const origins = [];
  if (localStorage.length || indexedDB.length) {
    const code = `(${readSelectedOrigin.toString()})(${JSON.stringify({ origin, localStorage, indexedDB })})`;
    const body = await contents.executeJavaScriptInIsolatedWorld(1011, [{ code }]);
    if (typeof body !== 'string' || Buffer.byteLength(body) > 1024 * 1024)
      throw new Error('Test storage unavailable');
    origins.push(JSON.parse(body));
  }
  const state = { cookies, origins };
  if (Buffer.byteLength(JSON.stringify(state)) > 1024 * 1024)
    throw new Error('Test storage unavailable');
  return state;
}
