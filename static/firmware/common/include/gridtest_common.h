#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "driver/gpio.h"

#ifdef __cplusplus
extern "C" {
#endif

#ifndef BOARD_ID
#define BOARD_ID 1
#endif

#ifndef FW_VERSION
#define FW_VERSION "1.0.0"
#endif

#ifndef WIFI_SSID
#define WIFI_SSID "MSI 0407"
#endif

#ifndef WIFI_PASS
#define WIFI_PASS "12345678"
#endif

#ifndef DISCOVERY_UDP_PORT
#define DISCOVERY_UDP_PORT 8766
#endif

#ifndef DEFAULT_SERVER_PORT
#define DEFAULT_SERVER_PORT 8765
#endif

typedef struct {
    int pin_num;       // Logical matrix pin number (1..64)
    gpio_num_t gpio;   // Physical ESP32-C6 GPIO
} gridtest_probe_map_t;

typedef void (*gridtest_cmd_cb_t)(const char *json_line);

/**
 * Initialize NVS and Wi-Fi STA with automatic reconnect + UDP server discovery
 * across network changes, plus persistent TCP client and automatic PINGs.
 */
void gridtest_net_start(const char *role_name, gridtest_cmd_cb_t on_cmd);

/** Send a newline-terminated JSON string to the active local server TCP socket. */
bool gridtest_net_send(const char *json_str);

/** Update Wi-Fi credentials in NVS at runtime and reconnect cleanly. */
void gridtest_net_set_wifi(const char *ssid, const char *pass);

/** Persist / load an integer setting in NVS namespace "gridtest". */
bool gridtest_nvs_get_int(const char *key, int32_t *out);
void gridtest_nvs_set_int(const char *key, int32_t val);

/** Check if currently connected to the local Python server over TCP. */
bool gridtest_net_is_connected(void);

/** Trigger non-blocking HTTP OTA update from local server URL (reboots on success). */
void gridtest_ota_start(const char *url);

/** Put all probe GPIOs safely into INPUT_PULLUP (never OUTPUT HIGH). */
void gridtest_probes_init_safe(const gridtest_probe_map_t *map, int count);

/** Drive a single logical probe pin OUTPUT LOW (returns false if not owned). */
bool gridtest_probes_drive_low(const gridtest_probe_map_t *map, int count, int pin_num);

/** Release all owned probe GPIOs back to INPUT_PULLUP. */
void gridtest_probes_release_all(const gridtest_probe_map_t *map, int count);

/** Sample all owned probe GPIOs; bit i == 1 means pin i is currently LOW. */
uint32_t gridtest_probes_read_mask(const gridtest_probe_map_t *map, int count);

#define GRIDTEST_STEPS_PER_REV 2048

/** 28BYJ-48 4-wire full-step stepper helper (matches Arduino Stepper 2048 steps/rev, 1-15 RPM). */
typedef struct {
    gpio_num_t pins[4]; // Wiring order: IN1, IN3, IN2, IN4
    int step_index;
    int rpm;
    int32_t current_steps;
    volatile bool abort_move;
} gridtest_stepper_t;

void gridtest_stepper_init(gridtest_stepper_t *st, gpio_num_t in1, gpio_num_t in3, gpio_num_t in2, gpio_num_t in4);
void gridtest_stepper_set_rpm(gridtest_stepper_t *st, int rpm);
void gridtest_stepper_step_once(gridtest_stepper_t *st, int dir);
void gridtest_stepper_move_steps(gridtest_stepper_t *st, int32_t delta_steps);
void gridtest_stepper_release(gridtest_stepper_t *st);

/** Lightweight zero-dependency flat JSON field extractors. */
bool gridtest_json_str(const char *json, const char *key, char *out, int out_len);
bool gridtest_json_int(const char *json, const char *key, int *out);
bool gridtest_json_double(const char *json, const char *key, double *out);

#ifdef __cplusplus
}
#endif
