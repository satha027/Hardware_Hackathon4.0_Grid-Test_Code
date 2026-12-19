/**
 * GridTest 3D Hardware Bridge Layer
 * Connects the /3d Digital Twin to real physical hardware via:
 *   1) Local Python Server WebSocket (ws://10.85.242.1:8765 or ws://127.0.0.1:8765)
 *   2) Direct Browser Web Serial API (115200 baud USB to Glyph-C6 / Stepper Controller)
 */

/**
 * @typedef {'disconnected' | 'connecting' | 'connected' | 'error'} BridgeState
 * @typedef {'ws' | 'serial'} BridgeTransport
 *
 * @typedef {Object} HardwareTelemetry
 * @property {number} [zCarr]
 * @property {number} [yBed]
 * @property {number} [thetaServo]
 * @property {number} [zLift]
 * @property {boolean} [contact]
 * @property {boolean} [lidClosed]
 * @property {string} [message]
 *
 * @typedef {Object} BoardNodeStatus
 * @property {number} board_id
 * @property {string} role
 * @property {string} ip
 * @property {string} fw
 *
 * @typedef {Object} BridgeCallbacks
 * @property {(state: BridgeState, info?: string) => void} [onStateChange]
 * @property {(telemetry: HardwareTelemetry) => void} [onTelemetry]
 * @property {(boards: BoardNodeStatus[]) => void} [onBoardsStatus]
 * @property {(state: Record<string, any>) => void} [onStateSync]
 * @property {(line: string, dir: 'tx' | 'rx' | 'sys') => void} [onLog]
 */

export class HardwareBridge {
	/** @param {BridgeCallbacks} [callbacks] */
	constructor(callbacks = {}) {
		/** @type {BridgeCallbacks} */
		this.callbacks = callbacks;
		/** @type {BridgeState} */
		this.state = 'disconnected';
		/** @type {BridgeTransport} */
		this.transport = 'ws';
		/** @type {WebSocket | null} */
		this.ws = null;
		/** @type {any} */
		this.serialPort = null;
		/** @type {WritableStreamDefaultWriter<Uint8Array> | null} */
		this.serialWriter = null;
		/** @type {ReadableStreamDefaultReader<Uint8Array> | null} */
		this.serialReader = null;
		this.serialAbort = false;
		this.encoder = new TextEncoder();
		this.decoder = new TextDecoder();
		this.rxBuffer = '';
		/** @type {number} */
		this.lastAxisSendMs = 0;
	}

	/**
	 * @param {BridgeState} nextState
	 * @param {string} [info]
	 */
	setState(nextState, info) {
		this.state = nextState;
		this.callbacks.onStateChange?.(nextState, info);
	}

	/**
	 * @param {string} line
	 * @param {'tx' | 'rx' | 'sys'} dir
	 */
	log(line, dir = 'sys') {
		this.callbacks.onLog?.(line, dir);
	}

	/** @returns {boolean} */
	static isWebSerialSupported() {
		return typeof navigator !== 'undefined' && 'serial' in navigator;
	}

	/** @param {string} url */
	connectWebSocket(url) {
		this.disconnect();
		this.transport = 'ws';
		this.setState('connecting', `Connecting to ${url}...`);
		this.log(`Connecting WS -> ${url}`, 'sys');

		try {
			const ws = new WebSocket(url);
			this.ws = ws;

			ws.onopen = () => {
				this.setState('connected', `WS connected (${url})`);
				this.log(`Connected to ${url}`, 'sys');
				this.sendCommand({ cmd: 'HELLO', client: 'gridtest-3d-twin' });
			};

			ws.onmessage = (ev) => {
				const raw = typeof ev.data === 'string' ? ev.data : '';
				if (!raw) return;
				for (const line of raw.split(/\r?\n/)) {
					if (line.trim()) this.handleIncomingLine(line.trim());
				}
			};

			ws.onerror = () => {
				this.setState('error', `WebSocket error on ${url}`);
				this.log(`WebSocket error (${url})`, 'sys');
			};

			ws.onclose = () => {
				if (this.ws === ws) {
					this.ws = null;
					if (this.state !== 'error') {
						this.setState('disconnected', 'WebSocket closed');
					}
					this.log('WebSocket disconnected', 'sys');
				}
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setState('error', msg);
			this.log(`WS connect failed: ${msg}`, 'sys');
		}
	}

	/** @param {number} [baudRate] */
	async connectSerial(baudRate = 115200) {
		this.disconnect();
		this.transport = 'serial';

		if (!HardwareBridge.isWebSerialSupported()) {
			const msg = 'Web Serial API requires Chrome or Edge over localhost/HTTPS.';
			this.setState('error', msg);
			this.log(msg, 'sys');
			return;
		}

		try {
			this.setState('connecting', 'Selecting USB serial port...');
			const navSerial = /** @type {any} */ (navigator).serial;
			const port = await navSerial.requestPort();
			await port.open({ baudRate });

			this.serialPort = port;
			this.serialAbort = false;
			if (port.writable) {
				this.serialWriter = port.writable.getWriter();
			}

			this.setState('connected', `USB Serial @ ${baudRate} baud`);
			this.log(`Serial opened @ ${baudRate} baud`, 'sys');
			void this.readSerialLoop();
			await this.sendCommand({ cmd: 'HELLO', client: 'gridtest-3d-twin' });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setState('error', msg);
			this.log(`Serial connect failed: ${msg}`, 'sys');
		}
	}

	async readSerialLoop() {
		if (!this.serialPort?.readable) return;
		try {
			this.serialReader = this.serialPort.readable.getReader();
			while (!this.serialAbort && this.serialReader) {
				const { value, done } = await this.serialReader.read();
				if (done) break;
				if (value) {
					this.rxBuffer += this.decoder.decode(value, { stream: true });
					const parts = this.rxBuffer.split(/\r?\n/);
					this.rxBuffer = parts.pop() ?? '';
					for (const line of parts) {
						if (line.trim()) this.handleIncomingLine(line.trim());
					}
				}
			}
		} catch (err) {
			if (!this.serialAbort) {
				this.log(`Serial read error: ${err instanceof Error ? err.message : String(err)}`, 'sys');
			}
		} finally {
			try {
				this.serialReader?.releaseLock();
			} catch {
				// ignore lock release errors
			}
			this.serialReader = null;
		}
	}

	/** @param {string} line */
	handleIncomingLine(line) {
		this.log(line, 'rx');
		try {
			const data = JSON.parse(line);
			if (data.type === 'BOARDS_STATUS' && Array.isArray(data.boards)) {
				this.callbacks.onBoardsStatus?.(data.boards);
				return;
			}
			if (data.type === 'STATE_SYNC' && data.state) {
				this.callbacks.onStateSync?.(data.state);
				return;
			}
			/** @type {HardwareTelemetry} */
			const tel = {};
			if (typeof data.z_mm === 'number') tel.zCarr = data.z_mm;
			if (typeof data.zCarr === 'number') tel.zCarr = data.zCarr;
			if (typeof data.y_mm === 'number') tel.yBed = data.y_mm;
			if (typeof data.yBed === 'number') tel.yBed = data.yBed;
			if (typeof data.servo_deg === 'number') tel.thetaServo = data.servo_deg;
			if (typeof data.thetaServo === 'number') tel.thetaServo = data.thetaServo;
			if (typeof data.z_lift_mm === 'number') tel.zLift = data.z_lift_mm;
			if (typeof data.contact === 'boolean') tel.contact = data.contact;
			if (typeof data.lid_closed === 'boolean') tel.lidClosed = data.lid_closed;
			if (typeof data.msg === 'string') tel.message = data.msg;

			if (Object.keys(tel).length > 0) {
				this.callbacks.onTelemetry?.(tel);
			}
		} catch {
			// Plain-text serial log line; already recorded via onLog
		}
	}

	/**
	 * @param {Record<string, unknown>} payload
	 * @returns {Promise<boolean>}
	 */
	async sendCommand(payload) {
		if (this.state !== 'connected') return false;
		const line = JSON.stringify(payload);

		if (this.transport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
			this.ws.send(line + '\n');
			this.log(line, 'tx');
			return true;
		}

		if (this.transport === 'serial' && this.serialWriter) {
			await this.serialWriter.write(this.encoder.encode(line + '\n'));
			this.log(line, 'tx');
			return true;
		}

		return false;
	}

	/**
	 * Throttled axis motion command (max ~20 Hz while dragging sliders).
	 * @param {{ zCarr: number, yBed: number, thetaServo: number, zLift: number }} axes
	 * @param {boolean} [force]
	 */
	async sendAxes(axes, force = false) {
		const now = performance.now();
		if (!force && now - this.lastAxisSendMs < 50) return false;
		this.lastAxisSendMs = now;
		return this.sendCommand({
			cmd: 'MOVE_AXIS',
			z_mm: Number(axes.zCarr.toFixed(2)),
			y_mm: Number(axes.yBed.toFixed(2)),
			servo_deg: Math.round(axes.thetaServo),
			z_lift_mm: Number(axes.zLift.toFixed(2))
		});
	}

	async sendEmergencyStop() {
		return this.sendCommand({ cmd: 'E_STOP' });
	}

	disconnect() {
		this.serialAbort = true;
		if (this.ws) {
			const sock = this.ws;
			this.ws = null;
			sock.close();
		}
		if (this.serialReader) {
			void this.serialReader.cancel().catch(() => {});
			this.serialReader = null;
		}
		if (this.serialWriter) {
			try {
				this.serialWriter.releaseLock();
			} catch {
				// ignore
			}
			this.serialWriter = null;
		}
		if (this.serialPort) {
			const p = this.serialPort;
			this.serialPort = null;
			void p.close().catch(() => {});
		}
		this.rxBuffer = '';
		if (this.state !== 'disconnected') {
			this.setState('disconnected', 'Disconnected');
		}
	}
}
