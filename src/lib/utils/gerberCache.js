/**
 * Client-side Gerber cache & history persistence using IndexedDB (supports large Gerber ZIPs > 5MB).
 */

const DB_NAME = 'gridtest_gerber_db';
const DB_VERSION = 1;
const STORE_NAME = 'history';
const ACTIVE_KEY = 'gridtest_gerber_active_v1';
const VIEWPORT_KEY = 'gridtest_gerber_viewport_v1';
const CACHE_SCHEMA_VERSION = 2;
const MAX_CACHED_ITEMS = 20;

/**
 * @typedef {import('#lib/data/gridtest.js').BoardPreset & {
 *   rawGerberTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
 *   outlineTraces?: import('#lib/utils/gerberParser.js').GerberTrace[],
 *   polygons?: import('#lib/utils/gerberParser.js').GerberPolygon[],
 *   bounds?: { widthMm: number, heightMm: number }
 * }} CachedBoard
 */

/**
 * @typedef {Object} GerberHistoryEntry
 * @property {string} id
 * @property {string} name
 * @property {string} gerberBundle
 * @property {string} boardSizeMm
 * @property {number} padCount
 * @property {number} traceCount
 * @property {number} drillCount
 * @property {string} savedAt
 * @property {number} timestamp
 * @property {number} [schemaVersion]
 * @property {CachedBoard} board
 */

/**
 * @returns {Promise<IDBDatabase>}
 */
function openDb() {
	return new Promise((resolve, reject) => {
		if (typeof window === 'undefined' || !window.indexedDB) {
			reject(new Error('IndexedDB unavailable'));
			return;
		}
		const req = window.indexedDB.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_NAME)) {
				db.createObjectStore(STORE_NAME, { keyPath: 'id' });
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
	});
}

/**
 * Load cached Gerber history entries from IndexedDB (newest first).
 * @returns {Promise<GerberHistoryEntry[]>}
 */
export async function loadGerberHistory() {
	try {
		const db = await openDb();
		const items = await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, 'readonly');
			const store = tx.objectStore(STORE_NAME);
			const req = store.getAll();
			req.onsuccess = () => {
				/** @type {GerberHistoryEntry[]} */
				const raw = Array.isArray(req.result) ? req.result : [];
				resolve(raw);
			};
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
		});
		db.close();
		return items
			.filter((item) => item.schemaVersion === CACHE_SCHEMA_VERSION)
			.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
	} catch {
		return [];
	}
}

/**
 * Load the last active cached Gerber ID.
 * @returns {string | null}
 */
export function loadActiveGerberId() {
	if (typeof window === 'undefined') return null;
	try {
		return window.localStorage.getItem(ACTIVE_KEY);
	} catch {
		return null;
	}
}

/**
 * Save active Gerber ID to localStorage.
 * @param {string} id
 */
export function saveActiveGerberId(id) {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(ACTIVE_KEY, id);
	} catch {
		// Ignore
	}
}

/**
 * Load saved canvas viewport (zoom, panX, panY).
 * @returns {{ zoom: number, panX: number, panY: number }}
 */
export function loadGerberViewport() {
	const fallback = { zoom: 1, panX: 0, panY: 0 };
	if (typeof window === 'undefined') return fallback;
	try {
		const raw = window.localStorage.getItem(VIEWPORT_KEY);
		if (!raw) return fallback;
		const parsed = JSON.parse(raw);
		return {
			zoom: typeof parsed.zoom === 'number' ? parsed.zoom : 1,
			panX: typeof parsed.panX === 'number' ? parsed.panX : 0,
			panY: typeof parsed.panY === 'number' ? parsed.panY : 0
		};
	} catch {
		return fallback;
	}
}

/**
 * Save canvas viewport (zoom, panX, panY) to localStorage.
 * @param {{ zoom: number, panX: number, panY: number }} vp
 */
export function saveGerberViewport(vp) {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(VIEWPORT_KEY, JSON.stringify(vp));
	} catch {
		// Ignore
	}
}

/**
 * Add or update a Gerber board in IndexedDB cache & history.
 * @param {CachedBoard} board
 * @returns {Promise<{ history: GerberHistoryEntry[], saved: boolean }>}
 */
export async function saveGerberToCache(board) {
	const traceCount = (board.rawGerberTraces?.length ?? 0) + (board.traces?.length ?? 0);
	const plainBoard = JSON.parse(JSON.stringify(board));

	/** @type {GerberHistoryEntry} */
	const entry = {
		id: board.id,
		name: board.name,
		gerberBundle: board.gerberBundle,
		boardSizeMm: board.boardSizeMm,
		padCount: board.gerberPads.length,
		traceCount,
		drillCount: board.drillHoles.length,
		savedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
		timestamp: Date.now(),
		schemaVersion: CACHE_SCHEMA_VERSION,
		board: plainBoard
	};

	try {
		const existing = await loadGerberHistory();
		const db = await openDb();

		// Remove duplicate bundle names & trim oldest beyond MAX_CACHED_ITEMS
		const duplicates = existing.filter((item) => item.gerberBundle === board.gerberBundle);
		const kept = existing.filter((item) => item.gerberBundle !== board.gerberBundle);
		const overflow = kept.slice(MAX_CACHED_ITEMS - 1);

		await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, 'readwrite');
			const store = tx.objectStore(STORE_NAME);
			for (const dup of duplicates) store.delete(dup.id);
			for (const old of overflow) store.delete(old.id);
			store.put(entry);
			tx.oncomplete = () => resolve(undefined);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
		});
		db.close();

		saveActiveGerberId(board.id);
		const history = await loadGerberHistory();
		return { history, saved: true };
	} catch {
		return { history: [], saved: false };
	}
}

/**
 * Remove a single entry from IndexedDB cache.
 * @param {string} id
 * @returns {Promise<GerberHistoryEntry[]>}
 */
export async function removeGerberFromCache(id) {
	try {
		const db = await openDb();
		await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, 'readwrite');
			tx.objectStore(STORE_NAME).delete(id);
			tx.oncomplete = () => resolve(undefined);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
		});
		db.close();
	} catch {
		// Ignore
	}
	return loadGerberHistory();
}

/**
 * Clear all cached Gerber files and history from IndexedDB.
 * @returns {Promise<void>}
 */
export async function clearGerberCache() {
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.removeItem(ACTIVE_KEY);
		} catch {
			// Ignore
		}
	}
	try {
		const db = await openDb();
		await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, 'readwrite');
			tx.objectStore(STORE_NAME).clear();
			tx.oncomplete = () => resolve(undefined);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
		});
		db.close();
	} catch {
		// Ignore
	}
}
