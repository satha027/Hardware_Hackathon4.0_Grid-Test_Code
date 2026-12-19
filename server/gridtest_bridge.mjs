#!/usr/bin/env node
/**
 * GridTest SvelteKit / Node.js Bridge Server (Zero external dependencies)
 * Runs automatically inside `npm run dev` via vite.config.js, or standalone via:
 *   node server/gridtest_bridge.mjs
 *
 * Ports:
 *   - TCP 8765  : Glyph-C6 (U1, U2, U3) persistent step & motion protocol
 *   - UDP 8766  : Auto-discovery responder across any Wi-Fi network change
 *   - HTTP 8767 : Local OTA firmware.bin server for U1, U2, U3
 *   - WS 8768   : Browser WebSocket bridge for /3d Real 3D Hardware Control
 */

import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATRIX_PINS, getMatrixPin } from '../src/lib/data/matrixPinMap.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

export const TCP_PORT = 8765;
export const UDP_DISCOVERY_PORT = 8766;
export const HTTP_OTA_PORT = 8767;
export const WS_BRIDGE_PORT = 8768;

const GLOBAL_KEY = '__gridtestBridgeInstance';

const STATE_DB_PATH = join(__dirname, 'gridtest_state.json');

let dbState = {
	zCarr: 60.0,
	yBed: 0.0,
	zMin: 50.5,
	zMax: 110.0,
	yMin: -12.0,
	yMax: 26.0,
	thetaServo: 0,
	zLift: 0.0,
	stepperRpm: 10,
	invertZDir: false,
	invertYDir: true
};

try {
	if (existsSync(STATE_DB_PATH)) {
		dbState = { ...dbState, ...JSON.parse(readFileSync(STATE_DB_PATH, 'utf8')) };
	}
} catch {
	// ignore corrupt db file
}

function saveDbState(patch) {
	dbState = { ...dbState, ...patch };
	try {
		writeFileSync(STATE_DB_PATH, JSON.stringify(dbState, null, 2), 'utf8');
	} catch {
		// ignore write errors
	}
}

/** @type {Map<number, { sock: net.Socket, ip: string, info: any, lastSeen: number }>} */
const boards = new Map();

/** @type {Set<net.Socket>} */
const wsClients = new Set();

/** @type {{ boardId: number, type: string, resolve: (msg: any) => void, timer: ReturnType<typeof setTimeout> }[]} */
const msgWaiters = [];
let scanRunning = false;
let scanAbort = false;
/** @type {{ idx: number, name: string, addr: string, ok: boolean }[]} */
let lastI2cScan = [];

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait for a specific JSON message `type` from `boardId`.
 * @param {number} boardId
 * @param {string} type
 * @param {number} [timeoutMs]
 * @returns {Promise<any | null>}
 */
function waitForBoardMsg(boardId, type, timeoutMs = 450) {
	return new Promise((resolveMsg) => {
		const entry = {
			boardId,
			type,
			resolve: (/** @type {any} */ msg) => {
				clearTimeout(entry.timer);
				resolveMsg(msg);
			},
			timer: setTimeout(() => {
				const idx = msgWaiters.indexOf(entry);
				if (idx !== -1) msgWaiters.splice(idx, 1);
				resolveMsg(null);
			}, timeoutMs)
		};
		msgWaiters.push(entry);
	});
}

function dispatchBoardWaiters(boardId, msg) {
	for (let i = msgWaiters.length - 1; i >= 0; i--) {
		const w = msgWaiters[i];
		if (w.boardId === boardId && w.type === msg.type) {
			msgWaiters.splice(i, 1);
			w.resolve(msg);
		}
	}
}

async function releaseAllBoards() {
	broadcastToBoards({ cmd: 'RELEASE' });
	await sleep(6);
}

/**
 * Run SCAN_I2C on U2 and cache expander availability.
 * @returns {Promise<{ idx: number, name: string, addr: string, ok: boolean }[]>}
 */
async function scanI2cExpanders() {
	if (!boards.has(2)) {
		lastI2cScan = [
			{ idx: 0, name: 'H3', addr: '0x27', ok: false },
			{ idx: 1, name: 'H1', addr: '0x26', ok: false },
			{ idx: 2, name: 'H2', addr: '0x25', ok: false }
		];
		return lastI2cScan;
	}
	const waitP = waitForBoardMsg(2, 'I2C_SCAN', 700);
	sendToBoard(2, { cmd: 'SCAN_I2C' });
	const resp = await waitP;
	if (resp && Array.isArray(resp.expanders)) {
		lastI2cScan = resp.expanders;
		broadcastWs(resp);
	}
	return lastI2cScan;
}

/**
 * Read all 64 matrix positions across whichever of U1/U2/U3 are online.
 * @returns {Promise<{ lowPins: number[], readBoards: number[], offlineBoards: number[] }>}
 */
async function readAllMatrixPins() {
	/** @type {number[]} */
	const readBoards = [];
	/** @type {number[]} */
	const offlineBoards = [];
	/** @type {Map<number, { bits: number, i2cBits: number }>} */
	const reads = new Map();

	const tasks = [1, 2, 3].map(async (bid) => {
		if (!boards.has(bid)) {
			offlineBoards.push(bid);
			return;
		}
		const waitP = waitForBoardMsg(bid, 'READ', 350);
		sendToBoard(bid, { cmd: 'READ_ALL' });
		const resp = await waitP;
		if (!resp) {
			offlineBoards.push(bid);
			return;
		}
		readBoards.push(bid);
		const bits = Number.parseInt(String(resp.bits ?? '0'), 16) || 0;
		const i2cBits = Number.parseInt(String(resp.i2c_bits ?? '0'), 16) || 0;
		reads.set(bid, { bits, i2cBits });
	});

	await Promise.all(tasks);

	/** @type {number[]} */
	const lowPins = [];
	for (const m of MATRIX_PINS) {
		const rd = reads.get(m.boardId);
		if (!rd) continue;
		if (m.kind === 'gpio' && m.readBit !== undefined) {
			if ((rd.bits >>> m.readBit) & 1) lowPins.push(m.pin);
		} else if (m.kind === 'i2c' && m.combinedI2cBit !== undefined) {
			if ((rd.i2cBits >>> m.combinedI2cBit) & 1) lowPins.push(m.pin);
		}
	}
	return { lowPins, readBoards, offlineBoards };
}

/** @param {import('../src/lib/data/matrixPinMap.js').MatrixPinEntry} meta */
async function driveMatrixPinLow(meta) {
	if (!boards.has(meta.boardId)) return false;
	if (meta.kind === 'gpio' && meta.hwPin !== undefined) {
		const ackP = waitForBoardMsg(meta.boardId, 'ACK', 250);
		sendToBoard(meta.boardId, { cmd: 'DRIVE_LOW', pin: meta.hwPin });
		await ackP;
		return true;
	}
	if (meta.kind === 'i2c' && meta.expander !== undefined && meta.i2cBit !== undefined) {
		const ackP = waitForBoardMsg(2, 'ACK', 250);
		sendToBoard(2, { cmd: 'I2C_DRIVE', expander: meta.expander, bit: meta.i2cBit });
		await ackP;
		return true;
	}
	return false;
}

/** @param {import('../src/lib/data/matrixPinMap.js').MatrixPinEntry} meta */
function isPinReachable(meta) {
	if (!boards.has(meta.boardId)) return false;
	if (meta.kind === 'i2c' && meta.expander !== undefined) {
		if (lastI2cScan.length > 0) {
			const ex = lastI2cScan.find((e) => e.idx === meta.expander);
			if (ex && !ex.ok) return false;
		}
	}
	return true;
}

async function runOpenAirCheck() {
	if (scanRunning) return;
	scanRunning = true;
	try {
		await releaseAllBoards();
		const i2c = await scanI2cExpanders();
		const open = await readAllMatrixPins();
		broadcastWs({
			type: 'OPEN_AIR_RESULT',
			stuckLowPins: open.lowPins,
			readBoards: open.readBoards,
			offlineBoards: open.offlineBoards,
			i2cExpanders: i2c
		});
	} finally {
		scanRunning = false;
	}
}

/** @param {number} pin */
async function runSinglePinProbe(pin) {
	if (scanRunning) return;
	const meta = getMatrixPin(pin);
	if (!meta) return;
	scanRunning = true;
	try {
		await releaseAllBoards();
		const ok = await driveMatrixPinLow(meta);
		if (!ok) {
			broadcastWs({
				type: 'PIN_PROBE_RESULT',
				pin,
				ok: false,
				error: `Board U${meta.boardId} offline`,
				followers: [],
				offlineBoards: [1, 2, 3].filter((b) => !boards.has(b))
			});
			return;
		}
		await sleep(12);
		const rd = await readAllMatrixPins();
		await releaseAllBoards();
		broadcastWs({
			type: 'PIN_PROBE_RESULT',
			pin,
			ok: true,
			followers: rd.lowPins.filter((p) => p !== pin),
			readBoards: rd.readBoards,
			offlineBoards: rd.offlineBoards
		});
	} finally {
		scanRunning = false;
	}
}

/**
 * @param {{ presetId?: string, expectedNets?: { name: string, pins: number[] }[], mode?: 'fast' | 'full' }} opts
 */
async function runPcbTest(opts) {
	if (scanRunning) return;
	scanRunning = true;
	scanAbort = false;
	const startedAt = Date.now();
	const expectedNets = Array.isArray(opts.expectedNets) ? opts.expectedNets : [];
	const mode = opts.mode === 'full' ? 'full' : 'fast';

	try {
		await releaseAllBoards();
		const i2c = await scanI2cExpanders();
		const pre = await readAllMatrixPins();
		const stuckSet = new Set(pre.lowPins);

		/** @type {Map<number, string>} */
		const expectedOwner = new Map();
		for (const net of expectedNets) {
			for (const p of net.pins) expectedOwner.set(p, net.name);
		}

		const driveSet = new Set();
		if (mode === 'full') {
			for (const m of MATRIX_PINS) driveSet.add(m.pin);
		} else {
			for (const net of expectedNets) {
				for (const p of net.pins) driveSet.add(p);
			}
		}
		const pinsToDrive = [...driveSet].sort((a, b) => a - b);

		// Union-Find for measured connectivity
		const parent = Array.from({ length: 65 }, (_, i) => i);
		const find = (/** @type {number} */ x) => {
			while (parent[x] !== x) {
				parent[x] = parent[parent[x]];
				x = parent[x];
			}
			return x;
		};
		const union = (/** @type {number} */ a, /** @type {number} */ b) => {
			const ra = find(a);
			const rb = find(b);
			if (ra !== rb) parent[ra] = rb;
		};

		/** @type {Record<number, number[]>} */
		const measuredAdj = {};
		let done = 0;
		for (const p of pinsToDrive) {
			if (scanAbort) break;
			const meta = getMatrixPin(p);
			if (!meta || !isPinReachable(meta) || stuckSet.has(p)) {
				done++;
				broadcastWs({ type: 'TEST_PROGRESS', done, total: pinsToDrive.length, pin: p, skipped: true, followers: [] });
				continue;
			}
			await releaseAllBoards();
			await driveMatrixPinLow(meta);
			await sleep(10);
			const rd = await readAllMatrixPins();
			await releaseAllBoards();

			const followers = rd.lowPins.filter((q) => q !== p && !stuckSet.has(q));
			measuredAdj[p] = followers;
			for (const q of followers) union(p, q);
			done++;
			broadcastWs({ type: 'TEST_PROGRESS', done, total: pinsToDrive.length, pin: p, followers });
		}

		if (scanAbort) {
			await releaseAllBoards();
			broadcastWs({ type: 'PCB_TEST_RESULT', overall: 'ABORTED', durationMs: Date.now() - startedAt, netResults: [], opens: [], shorts: [], stuckLowPins: pre.lowPins });
			return;
		}

		/** @type {{ name: string, pins: number[], status: 'PASS' | 'OPEN' | 'SHORT' | 'UNREACHABLE', missingPairs: [number, number][], extraPins: number[], unreachablePins: number[] }[]} */
		const netResults = [];
		/** @type {{ pinA: number, pinB: number, netA: string, netB: string }[]} */
		const opens = [];
		/** @type {{ pinA: number, pinB: number, netA: string, netB: string }[]} */
		const shorts = [];
		const shortKeySet = new Set();

		for (const net of expectedNets) {
			const unreachablePins = net.pins.filter((p) => {
				const m = getMatrixPin(p);
				return !m || !isPinReachable(m);
			});
			const reachablePins = net.pins.filter((p) => !unreachablePins.includes(p));
			/** @type {[number, number][]} */
			const missingPairs = [];

			for (let i = 0; i < reachablePins.length; i++) {
				for (let j = i + 1; j < reachablePins.length; j++) {
					if (find(reachablePins[i]) !== find(reachablePins[j])) {
						missingPairs.push([reachablePins[i], reachablePins[j]]);
						opens.push({ pinA: reachablePins[i], pinB: reachablePins[j], netA: net.name, netB: net.name });
					}
				}
			}

			/** @type {Set<number>} */
			const extraSet = new Set();
			for (const rp of reachablePins) {
				const root = find(rp);
				for (let q = 1; q <= 64; q++) {
					if (q === rp || stuckSet.has(q) || net.pins.includes(q)) continue;
					if (find(q) === root) {
						extraSet.add(q);
						const a = Math.min(rp, q);
						const b = Math.max(rp, q);
						const key = `${a}-${b}`;
						if (!shortKeySet.has(key)) {
							shortKeySet.add(key);
							shorts.push({
								pinA: a,
								pinB: b,
								netA: expectedOwner.get(a) ?? 'UNUSED',
								netB: expectedOwner.get(b) ?? 'UNUSED'
							});
						}
					}
				}
			}

			const extraPins = [...extraSet].sort((a, b) => a - b);
			/** @type {'PASS' | 'OPEN' | 'SHORT' | 'UNREACHABLE'} */
			let status = 'PASS';
			if (unreachablePins.length > 0) status = 'UNREACHABLE';
			else if (extraPins.length > 0) status = 'SHORT';
			else if (missingPairs.length > 0) status = 'OPEN';

			netResults.push({ name: net.name, pins: net.pins, status, missingPairs, extraPins, unreachablePins });
		}

		const hasUnreachable = netResults.some((n) => n.status === 'UNREACHABLE');
		const hasFault = opens.length > 0 || shorts.length > 0 || pre.lowPins.length > 0;
		const overall = hasFault ? 'FAIL' : hasUnreachable ? 'INCOMPLETE' : 'PASS';

		if (overall === 'PASS' || overall === 'FAIL') {
			sendToBoard(1, { cmd: 'SET_RESULT', result: overall });
		}

		broadcastWs({
			type: 'PCB_TEST_RESULT',
			presetId: opts.presetId ?? '',
			mode,
			overall,
			durationMs: Date.now() - startedAt,
			readBoards: pre.readBoards,
			offlineBoards: pre.offlineBoards,
			i2cExpanders: i2c,
			stuckLowPins: pre.lowPins,
			netResults,
			opens,
			shorts,
			measuredAdj
		});
	} finally {
		await releaseAllBoards();
		scanRunning = false;
	}
}

/** Find compiled firmware.bin in %TEMP%\gridtest_fw or static/firmware/ */
function findFirmwareBin(boardId) {
	const map = {
		1: ['u1_carrier', 'glyph_c6_u1'],
		2: ['u2_i2c_servo', 'glyph_c6_u2'],
		3: ['u3_matrix', 'glyph_c6_u3']
	};
	const entry = map[boardId];
	if (!entry) return null;
	const [sub, env] = entry;
	const candidates = [
		join(tmpdir(), 'gridtest_fw', sub, '.pio', 'build', env, 'firmware.bin'),
		join(ROOT_DIR, 'static', 'firmware', sub, '.pio', 'build', env, 'firmware.bin')
	];
	return candidates.find((p) => existsSync(p)) ?? null;
}

/** Determine laptop's local IP on the exact subnet reaching peerIp. */
function getLocalIpForPeer(peerIp) {
	return new Promise((resolveIp) => {
		const s = dgram.createSocket('udp4');
		s.connect(80, peerIp, () => {
			try {
				resolveIp(s.address().address);
			} catch {
				resolveIp('127.0.0.1');
			}
			s.close();
		});
		s.on('error', () => {
			resolveIp('127.0.0.1');
			try {
				s.close();
			} catch {
				// ignore
			}
		});
	});
}

function encodeWsFrame(text) {
	const payload = Buffer.from(text, 'utf8');
	const len = payload.length;
	let header;
	if (len < 126) {
		header = Buffer.from([0x81, len]);
	} else if (len < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x81;
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x81;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	return Buffer.concat([header, payload]);
}

function broadcastWs(payload) {
	if (wsClients.size === 0) return;
	const frame = encodeWsFrame(JSON.stringify(payload) + '\n');
	for (const sock of wsClients) {
		if (!sock.destroyed) {
			try {
				sock.write(frame);
			} catch {
				wsClients.delete(sock);
			}
		}
	}
}

function broadcastBoardStatus() {
	const list = [];
	for (const [id, b] of boards.entries()) {
		list.push({
			board_id: id,
			role: b.info?.role ?? `u${id}`,
			ip: b.ip,
			fw: b.info?.fw ?? '1.0.0',
			age_ms: Date.now() - b.lastSeen
		});
	}
	broadcastWs({ type: 'BOARDS_STATUS', boards: list });
}

function sendToBoard(boardId, payload) {
	const entry = boards.get(boardId);
	if (!entry || entry.sock.destroyed) return false;
	try {
		entry.sock.write(JSON.stringify(payload) + '\n');
		return true;
	} catch {
		return false;
	}
}

function broadcastToBoards(payload) {
	for (const id of boards.keys()) {
		sendToBoard(id, payload);
	}
}

async function handleWsCommand(msg) {
	const cmd = msg.cmd;
	if (!cmd) return;

	if (cmd === 'HELLO') {
		broadcastBoardStatus();
		broadcastWs({ type: 'STATE_SYNC', state: dbState });
		return;
	}

	if (cmd === 'MOVE_AXIS') {
		const patch = {};
		if (typeof msg.z_mm === 'number') {
			patch.zCarr = msg.z_mm;
			sendToBoard(1, { cmd: 'MOVE_Z', z_mm: msg.z_mm });
		}
		if (typeof msg.y_mm === 'number') {
			const yChanged = Math.abs(msg.y_mm - dbState.yBed) > 0.01;
			patch.yBed = msg.y_mm;
			sendToBoard(3, { cmd: 'MOVE_Y', y_mm: msg.y_mm });
			if (yChanged) sendToBoard(1, { cmd: 'SET_MOVING', moving: 1 });
		}
		if (typeof msg.servo_deg === 'number') {
			patch.thetaServo = msg.servo_deg;
			sendToBoard(2, { cmd: 'SET_SERVO', servo_deg: msg.servo_deg });
		}
		if (typeof msg.z_lift_mm === 'number') patch.zLift = msg.z_lift_mm;
		saveDbState(patch);
		return;
	}

	if (cmd === 'HOME') {
		saveDbState({ zCarr: 60.0, yBed: 0.0, thetaServo: 0, zLift: 0.0 });
		broadcastToBoards(msg);
		return;
	}

	if (cmd === 'E_STOP' || cmd === 'SET_RESULT' || cmd === 'SET_WIFI') {
		if (cmd === 'E_STOP') scanAbort = true;
		broadcastToBoards(msg);
		return;
	}

	if (cmd === 'STOP_TEST') {
		scanAbort = true;
		await releaseAllBoards();
		return;
	}

	if (cmd === 'SCAN_I2C') {
		await scanI2cExpanders();
		return;
	}

	if (cmd === 'CHECK_OPEN_AIR') {
		void runOpenAirCheck();
		return;
	}

	if (cmd === 'PING_PIN') {
		const pin = Number(msg.pin);
		if (pin >= 1 && pin <= 64) void runSinglePinProbe(pin);
		return;
	}

	if (cmd === 'RUN_PCB_TEST') {
		void runPcbTest({
			presetId: msg.preset_id,
			expectedNets: msg.expected_nets,
			mode: msg.mode
		});
		return;
	}

	if (cmd === 'SET_SPEED') {
		if (typeof msg.rpm === 'number') saveDbState({ stepperRpm: msg.rpm });
		broadcastToBoards(msg);
		return;
	}

	if (cmd === 'SET_LIMITS') {
		const patch = {};
		if (typeof msg.zMin === 'number') patch.zMin = msg.zMin;
		if (typeof msg.zMax === 'number') patch.zMax = msg.zMax;
		if (typeof msg.yMin === 'number') patch.yMin = msg.yMin;
		if (typeof msg.yMax === 'number') patch.yMax = msg.yMax;
		if (Object.keys(patch).length > 0) {
			saveDbState(patch);
			broadcastWs({ type: 'STATE_SYNC', state: dbState });
		}
		return;
	}

	if (cmd === 'SET_POS') {
		const patch = {};
		if (typeof msg.z_mm === 'number') {
			patch.zCarr = msg.z_mm;
			sendToBoard(1, { cmd: 'SET_POS', z_mm: msg.z_mm });
		}
		if (typeof msg.y_mm === 'number') {
			patch.yBed = msg.y_mm;
			sendToBoard(3, { cmd: 'SET_POS', y_mm: msg.y_mm });
		}
		saveDbState(patch);
		return;
	}

	if (cmd === 'SET_DIR') {
		const bid = Number(msg.board_id);
		const inv = msg.invert ? 1 : 0;
		if (bid === 1) saveDbState({ invertZDir: Boolean(inv) });
		if (bid === 3) saveDbState({ invertYDir: Boolean(inv) });
		const sent = bid ? sendToBoard(bid, { cmd: 'SET_DIR', board_id: bid, invert: inv }) : false;
		if (!bid) broadcastToBoards({ cmd: 'SET_DIR', invert: inv });
		broadcastWs({
			msg: bid
				? sent
					? `SET_DIR sent -> U${bid} invert=${inv} (saved)`
					: `SET_DIR saved (U${bid} offline — will apply on reconnect)`
				: `SET_DIR broadcast invert=${inv}`
		});
		broadcastWs({ type: 'STATE_SYNC', state: dbState });
		return;
	}

	if (cmd === 'PROBE_CYCLE') {
		broadcastWs({ type: 'TELEMETRY', msg: 'Running hardware probe cycle on U1/U2/U3...' });
		sendToBoard(1, { cmd: 'MOVE_Z', z_mm: 51.0 });
		return;
	}

	if (cmd === 'OTA_BOARD') {
		const bid = Number(msg.board_id);
		const entry = boards.get(bid);
		const binPath = findFirmwareBin(bid);
		if (!entry) {
			broadcastWs({ msg: `U${bid} not connected over Wi-Fi` });
			return;
		}
		if (!binPath) {
			broadcastWs({ msg: `U${bid} firmware.bin not built yet — run: node static/firmware/pio.js build u${bid}` });
			return;
		}
		const localIp = await getLocalIpForPeer(entry.ip);
		const url = `http://${localIp}:${HTTP_OTA_PORT}/firmware/u${bid}.bin`;
		sendToBoard(bid, { cmd: 'OTA_UPDATE', url });
		broadcastWs({ msg: `OTA pushed to U${bid} (${url})` });
	}
}

function decodeWsFrames(buffer, onMessage) {
	let offset = 0;
	while (offset + 2 <= buffer.length) {
		const b1 = buffer[offset];
		const b2 = buffer[offset + 1];
		const opcode = b1 & 0x0f;
		const masked = (b2 & 0x80) !== 0;
		let len = b2 & 0x7f;
		let pos = offset + 2;

		if (len === 126) {
			if (pos + 2 > buffer.length) break;
			len = buffer.readUInt16BE(pos);
			pos += 2;
		} else if (len === 127) {
			if (pos + 8 > buffer.length) break;
			len = Number(buffer.readBigUInt64BE(pos));
			pos += 8;
		}

		const maskLen = masked ? 4 : 0;
		if (pos + maskLen + len > buffer.length) break;

		const payload = Buffer.allocUnsafe(len);
		if (masked) {
			const mask = buffer.subarray(pos, pos + 4);
			pos += 4;
			for (let i = 0; i < len; i++) {
				payload[i] = buffer[pos + i] ^ mask[i % 4];
			}
		} else {
			buffer.copy(payload, 0, pos, pos + len);
		}
		offset = pos + len;

		if (opcode === 0x8) return { remaining: Buffer.alloc(0), closed: true };
		if (opcode === 0x1) onMessage(payload.toString('utf8'));
	}
	return { remaining: buffer.subarray(offset), closed: false };
}

/** @returns {Promise<void>} */
function closeServerAsync(srv) {
	return new Promise((resolveClose) => {
		try {
			srv.closeAllConnections?.();
			srv.close(() => resolveClose());
		} catch {
			resolveClose();
		}
	});
}

export async function startGridTestBridge(logger = console, owner = null) {
	const g = /** @type {any} */ (globalThis);
	const prev = g[GLOBAL_KEY];
	if (prev && prev.stop) {
		await prev.stop();
	}

	const instance = {
		owner,
		closed: false,
		/** @type {() => Promise<void>} */
		stop: async () => {}
	};
	g[GLOBAL_KEY] = instance;

	// 1. UDP Auto-Discovery Responder (port 8766)
	const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
	udp.on('message', async (buf, rinfo) => {
		try {
			const msg = JSON.parse(buf.toString('utf8').trim());
			if (msg.type === 'DISCOVER') {
				const localIp = await getLocalIpForPeer(rinfo.address);
				const reply = Buffer.from(
					JSON.stringify({
						type: 'SERVER_HERE',
						server_ip: localIp,
						tcp_port: TCP_PORT,
						ota_port: HTTP_OTA_PORT
					})
				);
				udp.send(reply, UDP_DISCOVERY_PORT, rinfo.address);
			}
		} catch {
			// ignore malformed packets
		}
	});
	udp.on('error', (err) => logger.warn?.(`[GridTest UDP] ${err.message}`));
	udp.bind(UDP_DISCOVERY_PORT, '0.0.0.0', () => {
		try {
			udp.setBroadcast(true);
		} catch {
			// ignore
		}
		logger.log?.(`[GridTest] UDP discovery listening on :${UDP_DISCOVERY_PORT}`);
	});

	// 2. TCP Coordinator for U1, U2, U3 (port 8765)
	const tcp = net.createServer((sock) => {
		sock.setNoDelay(true);
		sock.setKeepAlive(true, 5000);
		const remoteIp = (sock.remoteAddress ?? '').replace(/^::ffff:/, '');
		let boardId = null;
		let rxBuf = '';

		sock.on('data', (chunk) => {
			rxBuf += chunk.toString('utf8');
			let nl;
			while ((nl = rxBuf.indexOf('\n')) !== -1) {
				const line = rxBuf.slice(0, nl).trim();
				rxBuf = rxBuf.slice(nl + 1);
				if (!line) continue;
				try {
					const msg = JSON.parse(line);
					if (msg.type === 'HELLO') {
						boardId = Number(msg.board_id);
						const prev = boards.get(boardId);
						if (prev && prev.sock !== sock && !prev.sock.destroyed) {
							prev.sock.destroy();
						}
						boards.set(boardId, { sock, ip: remoteIp, info: msg, lastSeen: Date.now() });
						if (boardId === 1) {
							sendToBoard(1, { cmd: 'SET_POS', z_mm: dbState.zCarr });
							sendToBoard(1, { cmd: 'SET_DIR', invert: dbState.invertZDir ? 1 : 0 });
							sendToBoard(1, { cmd: 'SET_SPEED', rpm: dbState.stepperRpm });
						} else if (boardId === 3) {
							sendToBoard(3, { cmd: 'SET_POS', y_mm: dbState.yBed });
							sendToBoard(3, { cmd: 'SET_DIR', invert: dbState.invertYDir ? 1 : 0 });
							sendToBoard(3, { cmd: 'SET_SPEED', rpm: dbState.stepperRpm });
						}
						broadcastBoardStatus();
						broadcastWs({ msg: `U${boardId} (${msg.role}) online @ ${remoteIp}` });
					} else if (msg.type === 'PING' && boardId !== null) {
						const entry = boards.get(boardId);
						if (entry) entry.lastSeen = Date.now();
					} else {
						if (boardId !== null) dispatchBoardWaiters(boardId, msg);
						if (msg.type === 'AXIS_DONE') {
							const patch = {};
							if (typeof msg.z_mm === 'number') patch.zCarr = msg.z_mm;
							if (typeof msg.y_mm === 'number') {
								patch.yBed = msg.y_mm;
								sendToBoard(1, { cmd: 'SET_MOVING', moving: 0 });
							}
							if (Object.keys(patch).length > 0) saveDbState(patch);
						}
						if (msg.type !== 'READ' && msg.type !== 'ACK') {
							broadcastWs(msg);
						} else if (msg.cmd === 'SET_DIR' || msg.cmd === 'SET_POS' || msg.cmd === 'STOP_OR_HOME') {
							broadcastWs(msg);
						}
					}
				} catch {
					// ignore non-JSON
				}
			}
		});

		const onDrop = () => {
			if (boardId !== null && boards.get(boardId)?.sock === sock) {
				boards.delete(boardId);
				if (boardId === 3) sendToBoard(1, { cmd: 'SET_MOVING', moving: 0 });
				broadcastBoardStatus();
				broadcastWs({ msg: `U${boardId} disconnected` });
			}
		};
		sock.on('close', onDrop);
		sock.on('error', onDrop);
	});
	tcp.on('error', (err) => logger.warn?.(`[GridTest TCP] ${err.message}`));
	tcp.listen(TCP_PORT, '0.0.0.0', () => {
		logger.log?.(`[GridTest] TCP board coordinator listening on :${TCP_PORT}`);
	});

	// 3. HTTP OTA Server (port 8767)
	const otaSrv = http.createServer((req, res) => {
		const m = req.url?.match(/^\/firmware\/u([123])\.bin$/);
		if (!m) {
			res.writeHead(404);
			res.end('Not found');
			return;
		}
		const binPath = findFirmwareBin(Number(m[1]));
		if (!binPath) {
			res.writeHead(404);
			res.end(`Missing firmware.bin for U${m[1]}`);
			return;
		}
		const data = readFileSync(binPath);
		res.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': data.length
		});
		res.end(data);
	});
	otaSrv.on('error', (err) => logger.warn?.(`[GridTest OTA] ${err.message}`));
	otaSrv.listen(HTTP_OTA_PORT, '0.0.0.0', () => {
		logger.log?.(`[GridTest] HTTP OTA server listening on :${HTTP_OTA_PORT}`);
	});

	// 4. WebSocket Bridge Server for /3d UI (port 8768)
	const wsSrv = http.createServer((_, res) => {
		res.writeHead(200, { 'Content-Type': 'text/plain' });
		res.end('GridTest WebSocket Bridge');
	});
	wsSrv.on('upgrade', (req, sock) => {
		const key = req.headers['sec-websocket-key'];
		if (!key) {
			sock.destroy();
			return;
		}
		const accept = crypto
			.createHash('sha1')
			.update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
			.digest('base64');
		sock.write(
			'HTTP/1.1 101 Switching Protocols\r\n' +
				'Upgrade: websocket\r\n' +
				'Connection: Upgrade\r\n' +
				`Sec-WebSocket-Accept: ${accept}\r\n\r\n`
		);
		wsClients.add(sock);
		broadcastBoardStatus();

		let acc = Buffer.alloc(0);
		sock.on('data', (chunk) => {
			acc = Buffer.concat([acc, chunk]);
			const res = decodeWsFrames(acc, (text) => {
				for (const line of text.split(/\r?\n/)) {
					if (!line.trim()) continue;
					try {
						void handleWsCommand(JSON.parse(line.trim()));
					} catch {
						// ignore invalid JSON
					}
				}
			});
			acc = res.remaining;
			if (res.closed) {
				wsClients.delete(sock);
				sock.end();
			}
		});
		sock.on('close', () => wsClients.delete(sock));
		sock.on('error', () => wsClients.delete(sock));
	});
	wsSrv.on('error', (err) => logger.warn?.(`[GridTest WS] ${err.message}`));
	wsSrv.listen(WS_BRIDGE_PORT, '0.0.0.0', () => {
		logger.log?.(`[GridTest] Browser WebSocket bridge listening on ws://localhost:${WS_BRIDGE_PORT}`);
	});

	instance.stop = async () => {
		if (instance.closed) return;
		instance.closed = true;
		for (const sock of wsClients) {
			try {
				sock.destroy();
			} catch {
				// ignore
			}
		}
		wsClients.clear();
		for (const entry of boards.values()) {
			try {
				entry.sock.destroy();
			} catch {
				// ignore
			}
		}
		boards.clear();
		await Promise.all([
			new Promise((r) => {
				try {
					udp.close(() => r());
				} catch {
					r();
				}
			}),
			closeServerAsync(tcp),
			closeServerAsync(otaSrv),
			closeServerAsync(wsSrv)
		]);
		if (g[GLOBAL_KEY] === instance) {
			g[GLOBAL_KEY] = null;
		}
	};
}

/** Vite plugin to auto-start GridTest bridge during `npm run dev`. */
export function gridtestBridgePlugin() {
	return {
		name: 'gridtest-bridge-plugin',
		configureServer(server) {
			const owner = server.httpServer ?? Symbol('gridtest-server');
			void startGridTestBridge(server.config.logger, owner);
			server.httpServer?.once('close', () => {
				const cur = /** @type {any} */ (globalThis)[GLOBAL_KEY];
				if (cur && cur.owner === owner) {
					void cur.stop();
				}
			});
		}
	};
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
	startGridTestBridge(console);
}
