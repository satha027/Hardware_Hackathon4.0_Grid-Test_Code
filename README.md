# GridTest — Automated Bare PCB Electrical Tester (HH 4.0)

**GridTest** is a low-cost, Gerber-driven universal-grid bare PCB continuity tester (**Team 02 · Zeroes**, Problem Statement 10). A fixed **8×8 (64-pin) 2.54 mm pitch contact bed** driven by **3× PCBCUPID Glyph ESP32-C6** boards and **3× PCF8574 I2C LCD backpacks** scans bare PCBs electronically and compares measured connectivity against the board's own Gerber netlist using deterministic Union-Find diagnosis.

- **Demo Video:** https://youtu.be/pIrQina_RH4?si=ijdruz-9N469hi0F

## All Project Repositories

| Repository | Contents |
| :--- | :--- |
| **Code & Web Workbench** *(this repo)* | https://github.com/satha027/Hardware_Hackathon4.0_Grid-Test_Code |
| **3D CAD Models (STL)** | https://github.com/satha027/Hardware_Hackathon4.0_Grid-Test_CAD |
| **ESP-IDF Firmware (FirmGen)** | https://github.com/satha027/Hardware_Hackathon4.0_Grid-Test_Frimware |
| **PCB & Schematic** | https://github.com/satha027/Hardware_Hackathon4.0_Grid-Test_PCB |

## Repository Structure

| Path | Description |
| :--- | :--- |
| `src/routes/+page.svelte` | Main Dashboard — 8×8 grid, fault diagnosis, presets & batch history |
| `src/routes/gerber/+page.svelte` | RS-274X Gerber & drill ZIP viewer (top/bottom copper fill, track tracing, cache) |
| `src/routes/simulator/+page.svelte` | 2D kinematic pad-alignment simulator (Y-shift, −90°..+90° rotation) |
| `src/routes/3d/+page.svelte` | 1:1 mm Three.js 3D CAD digital twin (15 STLs, live WS/Web-Serial, `Min\|Mid\|Max` cal) |
| `src/routes/test/+page.svelte` | Live 8×8 PCB test console (Nail Check, I2C scan, click-to-probe, PASS/OPEN/SHORT) |
| `src/lib/data/matrixPinMap.js` | Single source-of-truth `R1C1–R8C8` (`64/64`) map matching `8x8_notes_table.md` & `Schematic4` |
| `server/gridtest_bridge.mjs` | Zero-dependency Node.js coordinator (`TCP :8765`, `UDP :8766`, `OTA :8767`, `WS :8768`) |
| `static/firmware/` | Working PlatformIO ESP-IDF firmware (`u1_carrier`, `u2_i2c_servo`, `u3_matrix`) + `pio.js` CLI |
| `static/models/` | 15 SolidWorks `.STL` models (1:1 mm) used by `/3d` |
| `static/pcb/` | EasyEDA Pro project, `Schematic4` PDF, and Gerber ZIP |
| `GridTest_Project_Submission.pdf` | Full 10-page technical submission report |

## Quick Start

### 1. Run Web Workbench + Bridge Server
```sh
npm install
npm run dev
```
This automatically starts both the SvelteKit UI and the Node.js coordinator bridge:
- Dashboard: `http://localhost:5173/`
- Gerber Viewer: `http://localhost:5173/gerber`
- Alignment Simulator: `http://localhost:5173/simulator`
- 3D Digital Twin & Axis Control: `http://localhost:5173/3d`
- Live 8×8 PCB Test Console: `http://localhost:5173/test`

### 2. Build & Upload Firmware (PlatformIO CLI)
```sh
node static/firmware/pio.js            # Interactive arrow-key COM port & board uploader
node static/firmware/pio.js build all  # Build U1, U2, and U3 binaries
node static/firmware/pio.js upload u1  # Upload U1 over USB (or u2 / u3)
```

### 3. Production Build
```sh
npm run build
npm run preview
```

## Hardware Summary

| Board | Role | Connections |
| :--- | :--- | :--- |
| **`U1` · Glyph-C6 #1** | Z-axis stepper, status LEDs, buzzer, limits, 11 probes | `A0–A3` stepper, `D14/D15` Red/Green LEDs (Red = moving, Green = idle), `D18` buzzer, `D20/D21` limits |
| **`U2` · Glyph-C6 #2** | MG90S servo, I2C master, 16 direct probes (+1 spare) | `D19` servo, `SDA=4/SCL=5` @ `3.3 V` to `H1 (0x26)`, `H2 (0x25)`, `H3 (0x27)` |
| **`U3` · Glyph-C6 #3** | Y-axis stage stepper, 16 direct probes | `A0–A3` stepper |
| **`H1 / H2 / H3` · PCF8574** | 21 expanded probe channels | `P0=RS, P1=RW, P2=EN, P4–P7=D4–D7` (`P3` backlight unused; `3.3 V` via `U13`) |
