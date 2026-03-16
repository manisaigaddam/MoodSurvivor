# MoodSurvivor Amazon Nova Setup Guide

This guide is for the current `vps` app only.

Scope:
- same `ESP32 + DHT11`
- same `Grid Survivor` game
- same AWS VPS
- no UI work right now
- no contract work right now

## First thing: your screenshot is normal

The Bedrock `Model access` page being retired is expected now.

For Amazon-owned serverless models like Nova, you usually do **not** manually request access from that old page anymore. The important parts now are:

1. use the correct AWS region
2. attach the right IAM role to your EC2 instance
3. invoke the model from code

## What this code now does

The VPS app now supports a hybrid Nova setup:

- ESP32 still sends room mood data to the VPS over WireGuard
- Amazon Nova only replans strategy on important triggers
- local VPS logic still picks a legal move every round
- if Nova fails, the game falls back to the old heuristic logic

That means:
- cheaper than calling Nova every turn
- smoother gameplay
- safer demo

## Important note about Service Quotas

If you open `Service Quotas` and see rows like:

- `Model customization ... tokens per day`
- `Model customization ... requests per minute`

those are **not** the main quotas for this app.

This project uses **serverless Bedrock inference**, not custom model deployment.

So if those `model customization` rows show `0`, that does **not** automatically mean your Nova serverless calls are broken.

The two useful interpretations from your recent tests are:

- `amazon.nova-micro-v1:0` returned `Too many tokens per day`
  - this means the request reached Bedrock, but Micro is quota-throttled for your account right now
- `amazon.nova-lite-v1:0` timed out at `1500ms`
  - this means the timeout was too short to judge Lite properly

So the immediate fix is:

1. use a longer smoke-test timeout
2. try Lite again
3. use Nova less often in-game

## Recommended AWS region

Use:

```bash
us-east-1
```

If you want to try another region later, make sure Nova is supported there and keep the EC2 instance role and the app env in the same region.

## Step 1: Create an IAM role for the EC2 instance

In AWS Console:

1. Open `IAM`
2. Go to `Roles`
3. Click `Create role`
4. Trusted entity type: `AWS service`
5. Use case: `EC2`
6. Click `Next`

Attach either:
- temporary easy path: `AmazonBedrockFullAccess`

or the smaller custom policy below.

### Recommended custom policy

Create a policy like `MoodSurvivorBedrockInvokePolicy` with this JSON:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "BedrockInference",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream",
        "bedrock:GetInferenceProfile",
        "bedrock:ListInferenceProfiles"
      ],
      "Resource": "*"
    }
  ]
}
```

Then attach that policy to the EC2 role.

Suggested role name:

```bash
MoodSurvivorBedrockEc2Role
```

## Step 2: Attach the IAM role to your existing EC2 VPS

In AWS Console:

1. Open `EC2`
2. Click `Instances`
3. Select your VPS instance
4. Top menu: `Actions`
5. `Security`
6. `Modify IAM role`
7. Select the role you created
8. Click `Update IAM role`

You do **not** need to recreate the instance.

## Step 3: Optional Bedrock console sanity check

You can verify Nova is available from the AWS console:

1. Open `Amazon Bedrock`
2. Make sure the region is `us-east-1`
3. Open `Model catalog`
4. Search for `Nova`
5. Confirm you can see models such as:
   - `amazon.nova-micro-v1:0`
   - `amazon.nova-lite-v1:0`

For this project, the best first attempt is the **US cross-region inference profile** for Nova Lite:

```bash
us.amazon.nova-lite-v1:0
```

Why:
- Bedrock docs list this as the US Nova Lite inference profile ID
- it can route across multiple US Regions instead of a single-region capacity pool
- that gives you a better chance when direct regional model IDs are throttled
- it is still good enough for this text-only game strategy use case

AWS docs also list these US inference profile IDs for Nova:

```bash
us.amazon.nova-micro-v1:0
us.amazon.nova-lite-v1:0
```

The Bedrock docs page for supported inference profiles explicitly lists:
- `us.amazon.nova-lite-v1:0`
- `us.amazon.nova-micro-v1:0`

So for this project:
- try `us.amazon.nova-lite-v1:0` first
- if that fails, try `us.amazon.nova-micro-v1:0`
- only then fall back to direct model IDs like `amazon.nova-lite-v1:0`

If Micro gives `Too many tokens per day`, switch to Lite temporarily:

```bash
amazon.nova-lite-v1:0
```

## Step 4: SSH into the EC2 VPS

Example:

```bash
ssh -i /path/to/your-key.pem ubuntu@YOUR_EC2_PUBLIC_IP
```

## Step 5: Verify the EC2 role is working

If AWS CLI is already installed:

```bash
aws sts get-caller-identity
```

Expected:
- it returns your AWS account identity
- it should not ask you to run `aws configure`

Important:
- on EC2 with an IAM role, you normally do **not** need `aws configure`
- do not paste access keys into `.env`

## Step 6: Clone the repo on the VPS

From your EC2 instance:

```bash
git clone YOUR_REPO_URL
cd YOUR_REPO_FOLDER/vps
```

If your folder structure is different, just `cd` into the `vps` folder that contains `server.js`.

## Step 7: Install dependencies

Inside `vps`:

```bash
npm install
```

This repo now includes the Bedrock SDK dependency, so `npm install` is enough.

## Step 8: Create the `.env` file

Inside `vps`:

```bash
cp env.example .env
```

Then edit `.env`.

### Minimum `.env` for Nova demo mode

Use this first:

```env
PORT=3000
ESP32_URL=http://10.0.0.2

AWS_REGION=us-east-1
NOVA_ENABLED=true
BEDROCK_MODEL_ID=us.amazon.nova-lite-v1:0
NOVA_TIMEOUT_MS=2500
NOVA_SMOKE_TIMEOUT_MS=12000
NOVA_REPLAN_EVERY_ROUNDS=5
NOVA_MAX_OUTPUT_TOKENS=120
NOVA_TEMPERATURE=0.2
NOVA_TOP_P=0.9

RPC_URL=https://testnet-rpc.monad.xyz
CHAIN_ID=10143
OPERATOR_PRIVATE_KEY=
BETTING_CONTRACT=
TREASURY_ADDRESS=

GAME_THRESHOLD=30
GAME_ROUND_INTERVAL_MS=3000
GAME_GRID_SIZE=8
```

Notes:
- leaving the blockchain fields blank is fine for now
- that makes the server run in demo mode for betting
- the game itself will still run
- `NOVA_TIMEOUT_MS` is for live gameplay
- `NOVA_SMOKE_TIMEOUT_MS` is for the one-off Bedrock connectivity test

### If direct model IDs are quota-throttled

Edit `.env` like this:

```env
BEDROCK_MODEL_ID=us.amazon.nova-lite-v1:0
NOVA_TIMEOUT_MS=2500
NOVA_SMOKE_TIMEOUT_MS=12000
NOVA_REPLAN_EVERY_ROUNDS=999
```

That does three useful things:
- uses the US cross-region Lite inference profile instead of the direct single-region model ID
- gives the smoke test enough time to finish
- makes the live game replan much less often so Lite is still practical

If Lite still feels slow in live matches, also try:

```env
GAME_ROUND_INTERVAL_MS=4000
```

## Step 9: Verify ESP32 is reachable from the VPS

Before testing Nova, make sure your existing WireGuard path still works:

```bash
curl http://10.0.0.2/mood
```

You should see JSON from the ESP32.

If this fails, fix WireGuard or `ESP32_URL` first.

## Step 10: Run the Nova smoke test

Inside `vps`:

```bash
npm run nova:smoke
```

Expected success:
- prints region and model
- prints timeout
- prints a JSON strategy object from Nova

If this works, your Bedrock setup is correct.

## Step 11: Start the game server

Inside `vps`:

```bash
npm start
```

On startup you should see a line like:

```bash
Amazon Nova: enabled (amazon.nova-micro-v1:0 @ us-east-1)
```

If Nova is disabled, check:
- `NOVA_ENABLED=true`
- `AWS_REGION`
- `BEDROCK_MODEL_ID`

## Step 12: Open the app

In your browser:

```bash
http://YOUR_EC2_PUBLIC_IP:3000
```

If you use a custom domain or reverse proxy later, that can come after the core demo works.

## How the new game loop works

The game no longer needs a Nova call every turn.

Current logic:

1. sensor data comes from ESP32
2. VPS stores latest room mood
3. Nova replans when needed:
   - game start
   - mood change
   - phase change
   - damage taken
   - every few rounds
4. local VPS scoring picks a legal move each round
5. if Nova fails, local heuristic fallback continues the game

This is the reason the game stays smooth and cheaper to run.

## Useful test commands

### Check AWS identity

```bash
aws sts get-caller-identity
```

### Check ESP32

```bash
curl http://10.0.0.2/mood
```

### Check server status

```bash
curl http://127.0.0.1:3000/api/status
```

### See current agent info

```bash
curl http://127.0.0.1:3000/api/agent
```

## Common errors

### `AccessDeniedException`

Cause:
- EC2 role missing Bedrock permissions
- wrong role attached
- region mismatch

Fix:
- re-check the IAM role
- re-attach role to the instance
- confirm `AWS_REGION=us-east-1`

### `Could not connect to the endpoint URL`

Cause:
- wrong region
- Bedrock not reachable from that environment

Fix:
- use `us-east-1`
- confirm outbound internet works from the VPS

### `Nova smoke test failed: Nova daily token quota reached...`

Cause:
- your account hit the daily token quota for that Nova model

Fix:
- first try `BEDROCK_MODEL_ID=us.amazon.nova-lite-v1:0`
- then try `BEDROCK_MODEL_ID=us.amazon.nova-micro-v1:0`
- only after that try direct IDs if needed
- rerun the smoke test
- or wait for quota reset

### `Nova smoke test failed: Nova timed out after ...`

Cause:
- the smoke-test timeout is too short
- this is especially common on the first request

Fix:
- set `NOVA_SMOKE_TIMEOUT_MS=12000`
- rerun the smoke test
- keep the gameplay timeout lower than the smoke-test timeout

### `Nova smoke test failed: Nova returned no text output`

Cause:
- model invocation succeeded but returned something unexpected

Fix:
- try `amazon.nova-lite-v1:0`
- rerun the smoke test

### ESP32 works but game still uses fallback

Cause:
- Nova call failed, so the server kept the local heuristic

Fix:
- run `npm run nova:smoke`
- inspect server logs for the fallback message

## Recommended next run order

Always do it in this order:

1. `aws sts get-caller-identity`
2. `curl http://10.0.0.2/mood`
3. `npm run nova:smoke`
4. `npm start`

If all 4 work, your VPS side is correctly set up.
