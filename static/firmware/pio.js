#!/usr/bin/env node
/**
 * Interactive PlatformIO Firmware Task Controller for GridTest (3x PCBCUPID Glyph-C6 / ESP32-C6).
 * Uses Arrow-Key (↑ / ↓ + Enter) terminal selection with zero external dependencies.
 *
 * Interactive mode:
 *   node static/firmware/pio.js
 *
 * Direct CLI mode:
 *   node static/firmware/pio.js status
 *   node static/firmware/pio.js list
 *   node static/firmware/pio.js build [u1|u2|u3|all]
 *   node static/firmware/pio.js upload [u1|u2|u3|all] [--port COM5]
 *   node static/firmware/pio.js monitor <u1|u2|u3> [--port COM5]
 */

import { spawn, execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const FIRMWARE_TARGETS = {
	u1: {
		id: 'u1',
		boardId: 1,
		name: '1) U1 · Glyph-C6 #1 — Up & Down (Z-Axis), Limit Switches, LEDs & Buzzer',
		dir: resolve(__dirname, 'u1_carrier'),
		env: 'glyph_c6_u1'
	},
	u2: {
		id: 'u2',
		boardId: 2,
		name: '2) U2 · Glyph-C6 #2 — Servo Gate & 3× I2C Boards (H1, H2, H3)',
		dir: resolve(__dirname, 'u2_i2c_servo'),
		env: 'glyph_c6_u2'
	},
	u3: {
		id: 'u3',
		boardId: 3,
		name: '3) U3 · Glyph-C6 #3 — Y-Axis Movable Stage & Probe Matrix',
		dir: resolve(__dirname, 'u3_matrix'),
		env: 'glyph_c6_u3'
	}
};

/** Resolve PlatformIO executable (PATH or standard VS Code PlatformIO install). */
function resolvePioBin() {
	const winPio = join(homedir(), '.platformio', 'penv', 'Scripts', 'pio.exe');
	const unixPio = join(homedir(), '.platformio', 'penv', 'bin', 'pio');
	if (process.platform === 'win32' && existsSync(winPio)) return winPio;
	if (process.platform !== 'win32' && existsSync(unixPio)) return unixPio;
	return 'pio';
}

/**
 * ESP-IDF fails if the project path contains whitespace (e.g. "HH 4.0 Zeroes").
 * Use a space-free junction in tmpdir, or mirror source files (excluding .pio) if junction is blocked.
 * @param {string} targetDir
 * @returns {string}
 */
function toSpaceFreeDir(targetDir) {
	if (!/\s/.test(targetDir) || process.platform !== 'win32') {
		return targetDir;
	}
	const tempBase = tmpdir();
	const safeRoot = !/\s/.test(tempBase)
		? join(tempBase, 'gridtest_fw')
		: join(dirname(targetDir).split(':')[0] + ':\\', 'gridtest_fw');

	if (!existsSync(safeRoot)) {
		try {
			symlinkSync(__dirname, safeRoot, 'junction');
		} catch {
			mkdirSync(safeRoot, { recursive: true });
		}
	}

	const rel = targetDir.slice(__dirname.length).replace(/^[\\/]+/, '');
	const safeTarget = rel ? join(safeRoot, rel) : safeRoot;

	// If safeRoot is a real directory (not a junction), sync latest source files excluding .pio
	for (const sub of ['common', 'u1_carrier', 'u2_i2c_servo', 'u3_matrix']) {
		const srcSub = join(__dirname, sub);
		const dstSub = join(safeRoot, sub);
		if (existsSync(srcSub) && !existsSync(join(safeRoot, 'pio.js'))) {
			cpSync(srcSub, dstSub, {
				recursive: true,
				force: true,
				filter: (p) => !p.includes(`${join('', '.pio')}`)
			});
		}
	}
	return safeTarget;
}

/**
 * Run a PlatformIO CLI command with live inherited stdio.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<number>}
 */
function runPio(args, cwd) {
	const bin = resolvePioBin();
	const safeCwd = toSpaceFreeDir(cwd);
	return new Promise((resolveCode, reject) => {
		const proc = spawn(bin, args, {
			cwd: safeCwd,
			stdio: 'inherit',
			shell: process.platform === 'win32' && bin === 'pio'
		});
		proc.on('error', (err) => reject(err));
		proc.on('close', (code) => resolveCode(code ?? 1));
	});
}

/**
 * Query connected serial COM ports via `pio device list --json-output`.
 * @returns {Promise<{ port: string, description: string, hwid: string }[]>}
 */
function listComPorts() {
	const bin = resolvePioBin();
	return new Promise((resolvePorts) => {
		execFile(bin, ['device', 'list', '--json-output'], { cwd: __dirname }, (err, stdout) => {
			if (err || !stdout) {
				resolvePorts([]);
				return;
			}
			try {
				const parsed = JSON.parse(stdout);
				if (Array.isArray(parsed)) {
					resolvePorts(
						parsed
							.map((d) => ({
								port: String(d.port ?? ''),
								description: String(d.description ?? 'USB Serial Device'),
								hwid: String(d.hwid ?? '')
							}))
							.filter((d) => d.port)
					);
					return;
				}
			} catch {
				// ignore parse errors
			}
			resolvePorts([]);
		});
	});
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Continuously poll COM ports until at least one port is connected.
 * @returns {Promise<{ port: string, description: string, hwid: string }[]>}
 */
async function waitForComPorts() {
	const frames = ['|', '/', '-', '\\'];
	let tick = 0;
	while (true) {
		const ports = await listComPorts();
		if (ports.length > 0) {
			if (tick > 0) process.stdout.write('\n');
			return ports;
		}
		process.stdout.write(`\r[${frames[tick % 4]}] Waiting for Glyph-C6 USB COM port... (plug in USB or Ctrl+C to exit)`);
		tick++;
		await sleep(1500);
	}
}

/**
 * Arrow-key (↑ / ↓ + Enter) interactive terminal selector.
 * @template T
 * @param {string} title
 * @param {{ label: string, value: T }[]} options
 * @returns {Promise<T>}
 */
function selectWithArrows(title, options) {
	return new Promise((resolveChoice) => {
		let index = 0;
		const stdin = process.stdin;
		const stdout = process.stdout;
		let renderedLines = 0;

		const render = () => {
			if (renderedLines > 0) {
				stdout.write(`\x1b[${renderedLines}A`);
			}
			stdout.write('\x1b[0J');
			const lines = [`\x1b[1m${title}\x1b[0m \x1b[90m(↑/↓ to move, Enter to select)\x1b[0m`];
			for (let i = 0; i < options.length; i++) {
				if (i === index) {
					lines.push(`  \x1b[32m❯ ${options[i].label}\x1b[0m`);
				} else {
					lines.push(`    \x1b[90m${options[i].label}\x1b[0m`);
				}
			}
			stdout.write(lines.join('\n') + '\n');
			renderedLines = lines.length;
		};

		readline.emitKeypressEvents(stdin);
		if (stdin.isTTY) stdin.setRawMode(true);
		stdin.resume();

		/** @param {string} _str @param {{ name?: string, ctrl?: boolean }} key */
		const onKeypress = (_str, key) => {
			if (key?.ctrl && key.name === 'c') {
				cleanup();
				process.exit(0);
			}
			if (key?.name === 'up' || key?.name === 'k') {
				index = (index - 1 + options.length) % options.length;
				render();
			} else if (key?.name === 'down' || key?.name === 'j') {
				index = (index + 1) % options.length;
				render();
			} else if (key?.name === 'return' || key?.name === 'enter') {
				const chosen = options[index].value;
				cleanup();
				resolveChoice(chosen);
			}
		};

		const cleanup = () => {
			stdin.off('keypress', onKeypress);
			if (stdin.isTTY) stdin.setRawMode(false);
			stdin.pause();
		};

		stdin.on('keypress', onKeypress);
		render();
	});
}

/**
 * Interactive terminal uploader with arrow-key selection.
 */
async function interactiveUploadLoop() {
	console.log('\n==============================================================');
	console.log('  GridTest · PCBCUPID Glyph-C6 PlatformIO Interactive Uploader');
	console.log('==============================================================\n');

	let keepGoing = true;
	while (keepGoing) {
		let selectedPort = '';

		while (!selectedPort) {
			const ports = await waitForComPorts();
			if (ports.length === 1) {
				const action = await selectWithArrows(
					`Detected 1 COM port: ${ports[0].port} (${ports[0].description})`,
					[
						{ label: `Use ${ports[0].port}`, value: 'use' },
						{ label: 'Rescan COM ports', value: 'rescan' },
						{ label: 'Quit', value: 'quit' }
					]
				);
				if (action === 'quit') return;
				if (action === 'use') selectedPort = ports[0].port;
			} else {
				const portOptions = [
					...ports.map((p) => ({
						label: `${p.port} — ${p.description}`,
						value: p.port
					})),
					{ label: '↻ Rescan COM ports', value: '__RESCAN__' },
					{ label: '✕ Quit', value: '__QUIT__' }
				];
				const chosen = await selectWithArrows(`Detected ${ports.length} COM ports — Select port:`, portOptions);
				if (chosen === '__QUIT__') return;
				if (chosen !== '__RESCAN__') selectedPort = chosen;
			}
		}

		const targetKey = await selectWithArrows(`\nSelect Glyph-C6 Board to Upload on ${selectedPort}:`, [
			{ label: FIRMWARE_TARGETS.u1.name, value: 'u1' },
			{ label: FIRMWARE_TARGETS.u2.name, value: 'u2' },
			{ label: FIRMWARE_TARGETS.u3.name, value: 'u3' },
			{ label: '← Change COM port', value: '__BACK__' },
			{ label: '✕ Quit', value: '__QUIT__' }
		]);

		if (targetKey === '__QUIT__') return;
		if (targetKey === '__BACK__') continue;

		const target = FIRMWARE_TARGETS[/** @type {keyof typeof FIRMWARE_TARGETS} */ (targetKey)];
		console.log(`\n=== Building & Uploading ${target.name} to ${selectedPort} ===\n`);
		const code = await runPio(['run', '-e', target.env, '-t', 'upload', '--upload-port', selectedPort], target.dir);
		if (code === 0) {
			console.log(`\n[OK] Successfully uploaded ${target.id.toUpperCase()} on ${selectedPort}!`);
		} else {
			console.log(`\n[FAILED] Upload exited with code ${code}.`);
		}

		const next = await selectWithArrows('\nNext action:', [
			{ label: 'Upload another board', value: 'again' },
			{ label: 'Open Serial Monitor (115200 baud)', value: 'monitor' },
			{ label: 'Exit', value: 'exit' }
		]);
		if (next === 'monitor') {
			await runPio(['device', 'monitor', '-b', '115200', '-p', selectedPort], target.dir);
			keepGoing = true;
		} else {
			keepGoing = next === 'again';
		}
		console.log('');
	}
}

/** @param {string} targetArg */
function resolveTargets(targetArg) {
	if (!targetArg || targetArg === 'all') {
		return Object.values(FIRMWARE_TARGETS);
	}
	const key = targetArg.toLowerCase();
	if (!(key in FIRMWARE_TARGETS)) {
		throw new Error(`Unknown target "${targetArg}". Expected u1, u2, u3, or all.`);
	}
	return [FIRMWARE_TARGETS[/** @type {keyof typeof FIRMWARE_TARGETS} */ (key)]];
}

/** @param {string[]} argv */
function parsePortFlag(argv) {
	const idx = argv.indexOf('--port');
	if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
	const eq = argv.find((a) => a.startsWith('--port='));
	return eq ? eq.split('=')[1] : undefined;
}

async function main() {
	const [, , cmd, targetArg = 'all', ...rest] = process.argv;

	if (!cmd || cmd === 'interactive' || cmd === 'menu') {
		await interactiveUploadLoop();
		return;
	}

	const port = parsePortFlag([targetArg, ...rest]);

	if (cmd === 'list') {
		console.log('GridTest PCBCUPID Glyph-C6 Firmware Targets:\n');
		for (const t of Object.values(FIRMWARE_TARGETS)) {
			const hasIni = existsSync(resolve(t.dir, 'platformio.ini'));
			console.log(`  [${t.id}] ${t.name}`);
			console.log(`       dir: ${t.dir} | env: ${t.env} | platformio.ini: ${hasIni ? 'OK' : 'MISSING'}`);
		}
		console.log('\nRun with no arguments for arrow-key interactive menu:');
		console.log('  node static/firmware/pio.js');
		return;
	}

	if (cmd === 'status') {
		const code = await runPio(['--version'], __dirname);
		if (code !== 0) process.exit(code);
		await runPio(['device', 'list'], __dirname);
		return;
	}

	if (cmd === 'build') {
		const targets = resolveTargets(targetArg);
		for (const t of targets) {
			console.log(`\n=== Building ${t.name} (${t.env}) ===`);
			const code = await runPio(['run', '-e', t.env], t.dir);
			if (code !== 0) process.exit(code);
		}
		return;
	}

	if (cmd === 'upload') {
		const targets = resolveTargets(targetArg);
		for (const t of targets) {
			console.log(`\n=== Uploading ${t.name} (${t.env}) ===`);
			const args = ['run', '-e', t.env, '-t', 'upload'];
			if (port) args.push('--upload-port', port);
			const code = await runPio(args, t.dir);
			if (code !== 0) process.exit(code);
		}
		return;
	}

	if (cmd === 'monitor') {
		const [t] = resolveTargets(targetArg === 'all' ? 'u1' : targetArg);
		const args = ['device', 'monitor', '-b', '115200'];
		if (port) args.push('-p', port);
		const code = await runPio(args, t.dir);
		process.exit(code);
	}

	console.error(`Unknown command: ${cmd}`);
	process.exit(1);
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
	main().catch((err) => {
		console.error('[pio.js] Error:', err?.message ?? err);
		process.exit(1);
	});
}
