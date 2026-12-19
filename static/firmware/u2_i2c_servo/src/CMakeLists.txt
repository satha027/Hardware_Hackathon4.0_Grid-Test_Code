idf_component_register(
    SRCS "main.c"
    INCLUDE_DIRS "."
    REQUIRES common esp_driver_gpio esp_driver_i2c esp_driver_ledc freertos esp_timer
)
