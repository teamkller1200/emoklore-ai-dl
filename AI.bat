@echo off
rem Qwen4-35B-A3B abliterated (GSQ-RCO-IQ3_XXS) on optimized engine build-q4-sm86-083-opt (256K, DFlash2)
setlocal
title Strata - Qwen4-35B-A3B GSQ-RCO-IQ3_XXS Opt (256K, DFlash2)

rem This file lives outside the Strata repo, so ROOT is fixed to D:\Strata\
set "ROOT=D:\Strata\"
set "EXE=%ROOT%build-q4-sm86-083-opt\strata.exe"
if not exist "%EXE%" (
  echo [error] Optimized engine not found: "%EXE%"
  exit /b 1
)

set "PACK_DIR=D:\Strata\packs\qwen4-35b-a3b-custom-gsq-iq3-xxs-abliterated"
set "NATIVE_GGUF=D:\Strata\models\qwen4-35b-a3b\prepared\GSQ-RCO-IQ3_XXS-abliterated\trunk40-GSQ-RCO-IQ3_XXS-abliterated.gguf"
set "PLE_GGUF=D:\Strata\models\qwen4-35b-a3b\Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-abliterated-00002-of-00002.gguf"
set "PROFILE_BIN=D:\Strata\models\qwen4-35b-a3b\prepared\GSQ-RCO-IQ3_XXS-abliterated\expert-profile-40x256.bin"
set "DFLASH_PACK=D:\Strata\dflash2\qwen4-35b-a3b-dflash2.q4_0-selq4.pack"
set "DRAFT_VOCAB=D:\Strata\dflash2\draft_vocab.bin"
set "MMPROJ_GGUF=D:\Strata\models\qwen4-35b-a3b\mmproj-BF16.gguf"
set "VISION_EXE=%LOCALAPPDATA%\Strata\components\shapes\q4_lite\engine\0.1.83-windows-x86_64-cuda-cuda13\strata-vision.exe"
set "CFG_DIR=%LOCALAPPDATA%\Strata\install"
if not exist "%CFG_DIR%" mkdir "%CFG_DIR%"
set "CFG=%CFG_DIR%\strata-qwen4-iq3_xxs-opt.json"

set "VRAM_RESERVE=1024"
set "RAM_KEEP_OFF=0"
if /i "%~1"=="--plan" goto :run_cfg
echo.
echo [Memory Limit] Default: VRAM reserve 1024 MiB / System RAM keep 8 GiB
echo   Y : Disable limits (--vram-reserve-mib 512 / --ram-keep-gib 0)
echo   N : Keep limits (1024 MiB VRAM reserve / 8 GiB RAM keep, safe with YouTube)
choice /c YN /n /m "Disable limits and maximize memory? [Y/N]: "
if errorlevel 2 goto :keep_limits
set "VRAM_RESERVE=512"
set "RAM_KEEP_OFF=1"
goto :run_cfg
:keep_limits
set "VRAM_RESERVE=1024"
set "RAM_KEEP_OFF=0"
:run_cfg

python -c "import json, os; args = ['--pack', os.environ['PACK_DIR'], '--native', os.environ['NATIVE_GGUF'], '--native-dense-gguf', os.environ['NATIVE_GGUF'], '--ple-gguf', os.environ['PLE_GGUF'], '--expert-profile', os.environ['PROFILE_BIN'], '--expert-cache', 'auto', '--prefill', '4096', '--vram-reserve-mib', os.environ['VRAM_RESERVE'], '--kv', 'int8', '--max-context', '262144', '--kv-resident', '16384', '--draft', 'dflash2', '--draft-model', os.environ['DFLASH_PACK'], '--draft-fallback', 'none', '--mtp-draft-vocab', os.environ['DRAFT_VOCAB'], '--spec', '6', '--draft-conf', '0.35', '--draft-tap', 'block-input', '--pool-cores', '2,4,6,8,10', '--vision']; uargs = ['--pool-cores', '2,4,6,8,10', '--spec', '6', '--draft-conf', '0.35', '--vram-reserve-mib', os.environ['VRAM_RESERVE']]; env = {}; (args.extend(['--ram-keep-gib', '0']), uargs.extend(['--ram-keep-gib', '0']), env.update({'STRATA_RAM_KEEP_GIB': '0'})) if os.environ['RAM_KEEP_OFF'] == '1' else None; cfg = {'exe': os.environ['EXE'], 'args': args, 'user_args': uargs, 'cwd': os.environ['ROOT'], 'tokenizer': os.path.join(os.environ['PACK_DIR'], 'tokenizer'), 'model_name': 'qwen4-35b-a3b-custom-gsq-iq3-xxs-abliterated', 'arch': 'qwen4exp_q4_lite', 'base_family': 'qwen4-35b-a3b', 'drafting': 'dflash2', 'vision': {'exe': os.environ['VISION_EXE'], 'mmproj': os.environ['MMPROJ_GGUF'], 'model': os.environ['NATIVE_GGUF'], 'gpu': False, 'max_tokens': 300, 'threads': 8}, 'gpu': 0, 'thinking': 'on', 'effort': 'high', 'sampling': {'presence_penalty': 0.0}}; cfg.update({'env': env}) if env else None; open(os.environ['CFG'], 'w', encoding='utf-8').write(json.dumps(cfg, indent=2))"
if errorlevel 1 exit /b 1

rem Start the TTS server (irodori-cpu on WSL2) in its own minimized window unless it is already running
if /i not "%~1"=="--plan" (
  curl -s -m 3 -o nul http://127.0.0.1:8081/health || start "irodori-cpu" /min wsl -e bash -c "~/.local/bin/irodori-cpu serve irodori-tts-v5-pdd4 --threads 2 --port 8081"
)

call strata serve --config "%CFG%" --host 127.0.0.1 --port 47831 %*
if errorlevel 1 pause