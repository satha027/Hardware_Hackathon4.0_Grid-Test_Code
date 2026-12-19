idf_component_register(
    SRCS "src/gridtest_net.c" "src/gridtest_ota.c" "src/gridtest_hal.c"
    INCLUDE_DIRS "include"
    REQUIRES esp_wifi esp_event esp_netif nvs_flash lwip esp_http_client esp_https_ota app_update esp_driver_gpio esp_timer
)
