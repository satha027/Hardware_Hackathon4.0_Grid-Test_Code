#include "gridtest_common.h"

#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_http_client.h"
#include "esp_https_ota.h"
#include "esp_ota_ops.h"

static const char *TAG = "gridtest_ota";
static bool s_ota_running = false;

static void ota_task(void *arg) {
    char *url = (char *)arg;
    ESP_LOGI(TAG, "Starting local HTTP OTA from: %s", url);

    gridtest_net_send("{\"type\":\"OTA_STATUS\",\"status\":\"downloading\"}\n");

    esp_http_client_config_t http_cfg = {
        .url = url,
        .timeout_ms = 15000,
        .keep_alive_enable = true,
    };

    esp_https_ota_config_t ota_cfg = {
        .http_config = &http_cfg,
    };

    esp_err_t ret = esp_https_ota(&ota_cfg);
    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "OTA update succeeded! Rebooting...");
        gridtest_net_send("{\"type\":\"OTA_STATUS\",\"status\":\"rebooting\"}\n");
        vTaskDelay(pdMS_TO_TICKS(300));
        esp_restart();
    } else {
        ESP_LOGE(TAG, "OTA update failed: %s", esp_err_to_name(ret));
        char err_msg[128];
        snprintf(err_msg, sizeof(err_msg),
            "{\"type\":\"OTA_STATUS\",\"status\":\"failed\",\"error\":\"%s\"}\n",
            esp_err_to_name(ret));
        gridtest_net_send(err_msg);
    }

    free(url);
    s_ota_running = false;
    vTaskDelete(NULL);
}

void gridtest_ota_start(const char *url) {
    if (!url || !url[0] || s_ota_running) return;
    s_ota_running = true;
    char *url_copy = strdup(url);
    if (!url_copy) {
        s_ota_running = false;
        return;
    }
    xTaskCreate(ota_task, "gridtest_ota", 8192, url_copy, 6, NULL);
}
