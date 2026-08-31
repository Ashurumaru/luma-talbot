/**
 * Окружение для прогона экранов. Отдельным модулем — и это не педантизм.
 *
 * Импорты вычисляются раньше любого присваивания в теле файла, поэтому
 * `process.env.X = ...`, написанное сверху `preview-screens.ts`, отработало бы
 * ПОСЛЕ того, как `config.ts` уже прочитал окружение и запомнил пустые строки.
 * Все ветки, которые зависят от адресов — медийные экраны, кнопка канала,
 * строка поддержки, — тогда просто не рисуются, и прогон молча проверяет
 * половину продукта.
 *
 * Импортируется первым. Порядок импортов сохраняется, и этого достаточно.
 */
process.env.EXAMPLE_GRID_URL = "https://example.test/grid.jpg";
process.env.EXAMPLE_FLASH_URL = "https://example.test/flash.jpg";
process.env.SUPPORT_URL = "https://t.me/lumatalbot_support";
process.env.CHANNEL_URL = "https://t.me/lumatalbot";
process.env.CHANNEL_ID = "@lumatalbot";
