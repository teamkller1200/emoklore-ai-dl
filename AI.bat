
@strata launch --family qwen4-35b-a3b --model gsq-rco-iq3_xxs-abliterated ^
  --model-path "D:\Strata\models\qwen4-35b-a3b\Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-abliterated-00001-of-00002.gguf" ^
  --custom-label gsq-iq3_xxs-abliterated ^
  --drafting dflash2 --context 256k --vision off --parallel 1 --access local --port 8080 --pool-cores 2,4,6,8,10
