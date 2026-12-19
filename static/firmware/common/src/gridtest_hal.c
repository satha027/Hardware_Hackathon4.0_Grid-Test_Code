#include "gridtest_common.h"

#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"

static const char *TAG = "gridtest_hal";

void gridtest_probes_init_safe(const gridtest_probe_map_t *map, int count) {
    for (int i = 0; i < count; i++) {
        gpio_config_t cfg = {
            .pin_bit_mask = (1ULL << map[i].gpio),
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_ENABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE
        };
        gpio_config(&cfg);
    }
    ESP_LOGI(TAG, "Initialized %d probe GPIOs in safe INPUT_PULLUP", count);
}

bool gridtest_probes_drive_low(const gridtest_probe_map_t *map, int count, int pin_num) {
    gridtest_probes_release_all(map, count);
    for (int i = 0; i < count; i++) {
        if (map[i].pin_num == pin_num) {
            gpio_set_direction(map[i].gpio, GPIO_MODE_OUTPUT);
            gpio_set_level(map[i].gpio, 0);
            return true;
        }
    }
    return false;
}

void gridtest_probes_release_all(const gridtest_probe_map_t *map, int count) {
    for (int i = 0; i < count; i++) {
        gpio_set_direction(map[i].gpio, GPIO_MODE_INPUT);
        gpio_set_pull_mode(map[i].gpio, GPIO_PULLUP_ONLY);
    }
}

uint32_t gridtest_probes_read_mask(const gridtest_probe_map_t *map, int count) {
    uint32_t mask = 0;
    for (int i = 0; i < count && i < 32; i++) {
        if (gpio_get_level(map[i].gpio) == 0) {
            mask |= (1U << i);
        }
    }
    return mask;
}

// Exact 4-step sequence matching Arduino Stepper(2048, IN1, IN3, IN2, IN4)
static const uint8_t FULL_STEP_SEQ[4][4] = {
    {1, 0, 1, 0},
    {0, 1, 1, 0},
    {0, 1, 0, 1},
    {1, 0, 0, 1}
};

void gridtest_stepper_init(gridtest_stepper_t *st, gpio_num_t in1, gpio_num_t in3, gpio_num_t in2, gpio_num_t in4) {
    st->pins[0] = in1;
    st->pins[1] = in3;
    st->pins[2] = in2;
    st->pins[3] = in4;
    st->step_index = 0;
    st->rpm = 10; // Safe default: 10 RPM (range 1..15 RPM)
    st->current_steps = 0;
    st->abort_move = false;

    for (int i = 0; i < 4; i++) {
        gpio_config_t cfg = {
            .pin_bit_mask = (1ULL << st->pins[i]),
            .mode = GPIO_MODE_OUTPUT,
            .pull_up_en = GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE
        };
        gpio_config(&cfg);
        gpio_set_level(st->pins[i], 0);
    }
}

void gridtest_stepper_set_rpm(gridtest_stepper_t *st, int rpm) {
    if (rpm < 1) rpm = 1;
    if (rpm > 30) rpm = 30;
    st->rpm = rpm;
}

void gridtest_stepper_step_once(gridtest_stepper_t *st, int dir) {
    int step_dir = (dir >= 0) ? 1 : -1;
    st->step_index = (st->step_index + step_dir + 4) % 4;
    for (int p = 0; p < 4; p++) {
        gpio_set_level(st->pins[p], FULL_STEP_SEQ[st->step_index][p]);
    }
    st->current_steps += step_dir;
}

void gridtest_stepper_move_steps(gridtest_stepper_t *st, int32_t delta_steps) {
    int dir = (delta_steps >= 0) ? 1 : -1;
    int32_t total = (delta_steps >= 0) ? delta_steps : -delta_steps;
    st->abort_move = false;

    int64_t last_yield_us = esp_timer_get_time();
    for (int32_t s = 0; s < total; s++) {
        if (st->abort_move) break;
        int rpm = (st->rpm >= 1 && st->rpm <= 30) ? st->rpm : 15;
        uint32_t step_delay_us = (uint32_t)(60000000UL / ((uint32_t)GRIDTEST_STEPS_PER_REV * (uint32_t)rpm));

        gridtest_stepper_step_once(st, dir);

        // Sleep using vTaskDelay when >= 10ms so IDLE task & TCP stay responsive
        int64_t now_us = esp_timer_get_time();
        uint32_t rem_us = step_delay_us;
        if (rem_us >= 10000U) {
            TickType_t ticks = pdMS_TO_TICKS(rem_us / 1000U);
            if (ticks > 0) {
                vTaskDelay(ticks);
                rem_us %= 10000U;
                last_yield_us = esp_timer_get_time();
            }
        }
        if (rem_us > 0) {
            esp_rom_delay_us(rem_us);
        }
        if (now_us - last_yield_us >= 100000LL) {
            vTaskDelay(1);
            last_yield_us = esp_timer_get_time();
        }
    }
}

void gridtest_stepper_release(gridtest_stepper_t *st) {
    for (int p = 0; p < 4; p++) {
        gpio_set_level(st->pins[p], 0);
    }
}

static const char *find_json_val(const char *json, const char *key) {
    if (!json || !key) return NULL;
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *p = strstr(json, pat);
    if (!p) return NULL;
    p += strlen(pat);
    while (*p == ' ' || *p == '\t' || *p == ':') p++;
    return p;
}

bool gridtest_json_str(const char *json, const char *key, char *out, int out_len) {
    const char *v = find_json_val(json, key);
    if (!v || *v != '"') return false;
    v++;
    int i = 0;
    while (*v && *v != '"' && i < out_len - 1) {
        out[i++] = *v++;
    }
    out[i] = '\0';
    return true;
}

bool gridtest_json_int(const char *json, const char *key, int *out) {
    const char *v = find_json_val(json, key);
    if (!v || (*v != '-' && (*v < '0' || *v > '9'))) return false;
    *out = atoi(v);
    return true;
}

bool gridtest_json_double(const char *json, const char *key, double *out) {
    const char *v = find_json_val(json, key);
    if (!v || (*v != '-' && (*v < '0' || *v > '9'))) return false;
    *out = atof(v);
    return true;
}
