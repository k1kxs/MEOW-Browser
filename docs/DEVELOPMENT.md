# Разработка MEOW Browser

Приложение написано на JavaScript и Electron. Команды ниже выполняются в PowerShell из корня репозитория на Windows x64. Для ветки Node.js 24 используйте версию 24.11.0 или новее с npm.

## Запуск из исходников

1. Установите зависимости командой `npm.cmd ci`.
2. Создайте в корне проекта папку `dist` и сохраните туда [архив Chromium для MEOW 0.6.1](https://github.com/k1kxs/MEOW-Browser/releases/download/v0.6.1/orbit-chromium-157.0.8103.51-9f912a0608a9-win-x64.zip) под исходным именем. Приложение само распакует его при запуске.
3. Укажите отдельную папку для тестовых профилей и запустите приложение.

```powershell
$env:ORBIT_DATA_DIR = Join-Path $PWD 'test-results\dev-profile'
npm.cmd start
```

Архив нужен при сборке и запуске из исходников. В пользовательский установщик он уже включён. Версия, SHA-256 архива и контрольные суммы файлов перечислены в [манифесте Chromium](../orbit-chromium-manifest.json). Патчи хранятся в [native/chromium](../native/chromium).

## Сборка

```powershell
npm.cmd run build:installer
```

Сборщик проверит архив Chromium по манифесту и напечатает путь к готовому EXE в `dist/installers`. Если архив находится в другом каталоге, передайте путь через `npm.cmd run build:installer -- --engine "D:\Downloads\orbit-chromium-157.0.8103.51-9f912a0608a9-win-x64.zip"`.

Для portable-комплекта выполните `npm.cmd run build`, затем `node scripts/build-kit.cjs`. Если в `dist` уже есть отчёт приёмки той же версии, сборщик выведет новый каталог в `dist/candidates`. Передайте его в `node scripts/build-kit.cjs --build-dir <каталог>`. Для сборки распакованного приложения выполните `npm.cmd run pack`.

## Проверки

| Команда | Что проверяет |
| --- | --- |
| `npm.cmd test` | Модульные тесты настроек, хранилища, прокси и движков |
| `node test/auto-provision-desktop.cjs` | Первый запуск из исходников с локальным архивом Chromium и создание профиля во время подготовки |
| `npm.cmd run review:design` | Реальное окно Electron, светлая и тёмная темы, клавиатура, узкое окно и снимки с тестовыми профилями |
| `node test/installed-first-profile.cjs --exe "<путь к установленному MEOW Browser.exe>" --report "<путь к отчёту.json>"` | Запуск профиля в установленном приложении, локальная страница и сохранение данных после перезапуска |

Сценарий `review:design` открывает в том числе профили Camoufox. Для него подготовьте дополнительный движок через меню «Движки» в приложении.

Для проверки portable-комплекта выполните `node test/kit-first-run.cjs --kit <ZIP>`. Для проверки обновления между версиями используйте `node test/upgrade-from-previous.cjs --from <предыдущий-ZIP> --kit <новый-ZIP>`.
