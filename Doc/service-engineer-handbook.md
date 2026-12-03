# Field engineer handbook — update the Jetson dashboard

Use this at site. You do not need to know the code, Docker, or Python. Every laptop command is run from the project folder, the folder that contains `scripts` and `frontend`.

The Jetson has no internet. Do not clone the project on the Jetson. Do not rebuild the base image. The laptop already has the update. One command copies that update into the running app and restarts it.

The update command is:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --yes
```

Replace `<JETSON_IP>` with the address of the board in front of you. The address changes with the network. Do not reuse an old address without checking it.

## 1. What you are updating

The dashboard is two programs that are already installed on the Jetson:

- The page in the browser: `http://<JETSON_IP>/`
- The backend that talks to the GPIO, VFDs, sensors, and cameras. The page reaches it through `/api`.

A normal update replaces the code of those two programs and restarts them. It keeps the existing containers and the existing base image. It does not change VFD addresses, GPIO pin numbers, or camera devices.

Restarting the backend ends an experiment that is still recording. Stop the run from the dashboard first, unless the site has said that run can be ended. `--yes` tells the script to continue and end that run.

After a successful update, the page has these parts:

- **Board date and time** in the purple header. It is optional. Set it once after power-on if the operator wants a board clock. It locks until the next power-on.
- **Run date and time** inside Experiment Control. Start Run stays off until this is filled in. Each run needs its own date and time.
- **USB Mount.** It should become **Available**. **Checking** means the board has not answered yet. **Not mounted** means the board says the USB recordings disk is not mounted.
- **Board temperature** under Status / Indicator. It shows the chip temperature and whether the software is answering. Warm starts at 70°C and hot starts at 80°C on the chip, not the room.

## 2. What must already be on the laptop

Bring the project folder on the laptop or on a USB stick that you copy onto the laptop. Use the folder you were given for this update. A fresh download or clone of an older branch does not contain this update.

Before you leave for site, confirm all of these on the laptop:

- The folder contains `scripts/deploy_to_jetson.sh` and `frontend`.
- `frontend/node_modules` exists. Building the page uses that folder. It does not need internet on the Jetson. If `node_modules` is missing, the deploy stops and tells you to run `npm install` from the `frontend` folder. That install needs internet, so do it before you go to site.
- This laptop can log in to the Jetson as user `saurabh` with an SSH key. The script does not ask for a password. If the key is not on the board, the command stops with `Permission denied`. Retrying will not install the key.

The Jetson does not need git, npm, or internet for this update.

## 3. Do not do these things

| Do not do this | Why |
| --- | --- |
| Clone or copy the project on the Jetson and expect the page to change | The running app reads one folder, the folder mounted into the backend container. On the older boards that folder is `/home/saurabh/Saurabh/Jetson_Nano_WebRTC_POC/jetson-nano-webrtc-dashboard`. The script finds that folder itself. |
| Run `sudo systemctl stop jetson-dashboard` or `sudo systemctl restart jetson-dashboard` | The boot service deletes the backend container. If the next start fails, the site has no backend. |
| Run `docker rm`, `docker rmi`, or `docker-compose down` | The container or the image is gone. Stop and start keep them. |
| Rebuild the Docker image, or run `scripts/build_base_image.sh` | A code update does not need a new image. A rebuild is slow, can take hours, and is only for recovery when the container itself is missing. |
| Keep retrying after `Permission denied (publickey)` | The board is up, but this laptop's key is not on it. |
| Edit SSH config by hand after `REMOTE HOST IDENTIFICATION HAS CHANGED` | The board was replaced or reinstalled. Use `--new-board` once, only after you have confirmed the IP is the Jetson in front of you. |

These messages are normal and do not mean the copy failed:

- `tar: time stamp in the future` — the Jetson clock has no battery.
- `tar: Ignoring unknown extended header keyword 'LIBARCHIVE.xattr.com.apple.provenance'` — Mac file labels. The files still copy.

## 4. On site, in this order

### Step 1. Find the Jetson IP

On a monitor attached to the Jetson, open a terminal and run:

```bash
hostname -I
```

Use the first address. Write it down. The laptop and the Jetson must be on the same network.

### Step 2. Open a terminal on the laptop and enter the project folder

```bash
cd /path/to/the/project/folder
```

Use the real path of the folder you brought. The prompt's folder must contain `scripts`.

### Step 3. Check that this laptop can see the app

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
```

Healthy output contains:

- `jetson-nano-backend` with status `Up`
- `jetson-nano-frontend` with status `Up`
- `page HTTP 200, backend HTTP 200`

Write down the line `Project folder:`. That is the only folder the running app reads.

The first time this laptop sees that board, SSH refuses the connection. The script tells you to add `--new-board`. Run this once, then continue without it:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status --new-board
```

If a container line says the container does not exist, do not deploy. Go to section 7, "A container is missing".

### Step 4. Stop a recording if one is running

Open `http://<JETSON_IP>/`. If Experiment Control shows **Stop Run**, stop the run and wait until it says there is no active run. The update restarts the backend, and that ends a recording.

If the site has already agreed the run can be ended, step 5 will end it because of `--yes`.

### Step 5. Deploy

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --yes
```

The script does this, in order:

1. Logs in over SSH. It will not wait for a password.
2. Asks Docker which folder the backend container is using, and copies files only there.
3. Prints the laptop branch and any local edits. Read that list. Those are the files that will be sent.
4. Stops if a run is recording, unless `--yes` was passed.
5. Builds the dashboard page on the laptop.
6. Packs `backend/app` and the built page.
7. Saves the current backend and page on the Jetson under `.field_deploy_backup`, for one rollback.
8. Stops the page container, then the backend container. It does not delete them.
9. Copies the new backend into the live folder and copies the new page into the web container.
10. Starts the backend, then the page.
11. Checks `http://<JETSON_IP>/` and `http://<JETSON_IP>/api/experiments/active`.

Wait for the last lines:

```text
[deploy] SUCCESS
[deploy] Open: http://<JETSON_IP>/
[deploy] Code folder on the Jetson: <the live folder>
```

The page can take up to half a minute to answer after the restart. The script already waits and retries. Do not start a second deploy while the first one is still printing.

### Step 6. Check the page

Open `http://<JETSON_IP>/` and hard-refresh the browser so it does not show the old page.

| What you should see | What it means |
| --- | --- |
| The page opens | The web container is up. |
| Board date and time is in the header, with a Set button | This update is on the board. The Set button is on when the clock is not saved yet. |
| Experiment Control leaves **Checking run…** and shows **Start Run** | The board answered. **Start Run** stays off until Run date and time is filled in. That is expected. |
| USB Mount becomes **Available** | The recordings disk is mounted. **Checking** for a short time is normal right after restart. |
| Status / Indicator shows a board temperature, such as 36°C, and "Software is answering" | The chip sensor is readable and the backend is up. |

Fill in Run date and time only if you were asked to start a test run. After Start Run, refresh the browser. The same run should still show **Stop Run**. Then stop the test run.

## 5. Other commands

Run these on the laptop, from the project folder. Replace the IP each time.

Check, without changing anything:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
```

Stop the page and backend. The containers stay installed:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --stop
```

Start them again after a stop, when you did not copy new code:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --start
```

Put back the previous version saved by the last successful deploy, and start the app:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --rollback
```

Rollback goes back one update only. If it says there is no saved backend, the previous deploy never finished the save step.

Show the last backend and page log lines:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --logs
```

Add `--new-board` only for the first connection from this laptop to a new or replaced Jetson.

Use these only when a developer asks for them:

- `--user <name>` if the board login is not `saurabh`
- `--port <port>` if SSH is not on port 22
- `--remote-dir <full path>` only when Docker cannot reveal the live folder and someone has confirmed the path
- `--skip-frontend-build` only when `frontend/dist` was just built and nothing in `frontend/src` changed after that

## 6. Troubleshooting

Run status first, then logs if the page is wrong. Use the first matching row.

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --logs
```

| What you see | What to do |
| --- | --- |
| `No route to host`, `Connection timed out`, or `Connection refused` | Check power, the network cable, and the IP from `hostname -I`. The update cannot start. |
| `Permission denied` or `publickey` | Stop. This laptop's key is not on the board. Ask the person who prepared the board to add the key. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` or `Host key verification failed` | Confirm this IP is the Jetson in front of you. Then run the same command with `--new-board` once. |
| `npm is not installed` or `frontend/node_modules is missing` | The laptop cannot build the page. Do not continue at site. `node_modules` has to be installed on the laptop before travel. |
| `An experiment is still recording` and the command exits | Stop the run in the browser, then run the deploy again. Use `--yes` only if the site said the run can be ended. |
| `Could not find the backend container` or the script refuses to guess the folder | Do not pass a folder path yourself. Go to "A container is missing" below. |
| `One of the app containers is missing. Files were not changed.` | The copy did not happen. Recover the container, then deploy again. |
| Both containers say `Exited` | Run `--start`. |
| Both containers say `Up`, but the page HTTP code is not 200 | Wait 30 seconds and run `--status` again. If it is still not 200, run `--logs`. Do not delete the containers. |
| The browser still shows the old page after `SUCCESS` | Hard-refresh the browser. The address must be `http://<JETSON_IP>/` for this board. |
| **Checking run…** stays for more than a minute | The board is slow to answer after a restart. Wait, then press **Retry** in Experiment Control, or refresh the page once. Do not start a second deploy. |
| **Start Run** is visible but grey | Fill in **Run date and time**. The button turns on after that. The board date in the header is optional and does not enable Start Run. |
| USB Mount stays on **Checking** | Wait up to a minute and refresh once. The disk check shares the same slow answer as the run check. |
| USB Mount says **Not mounted** and stays there | The board answered, and the recordings disk is not mounted. Check that the USB drive is seated. Do not rebuild the image. Run `--status` and `--logs`, and send them back. |
| The page opens, then video or sensor numbers stay empty | The update is on the board. This is a camera, VFD, or sensor connection. Run `--logs` and send the output. |
| Status / Indicator says the software has stopped answering | The page is open in the browser, but the backend stopped answering. Run `--status`. If the backend is `Exited`, run `--start`. If it is `Up`, run `--logs`. |
| The website will not load at all, and the board was hot | You cannot see the temperature while the page is down. After the page loads again, read Board temperature. If it says the chip was hot before this start, record that number and the time. If it says the last saved temperature was not hot, the failure to load is not explained by that reading. |
| Deploy failed halfway and the page is worse | Run `--rollback`, then `--status`. |
| `tar: time stamp in the future` or `LIBARCHIVE.xattr` | Ignore those lines. Look for `SUCCESS` or the real error under them. |

A wrong Jetson clock does not by itself stop the page from opening. Operators set the board date and the run date on the page. Do not run `date` or `timedatectl` on the Jetson.

After a hard power cut, Docker or the SD card may not come back. If port 80 never opens and `--status` cannot see the containers, that is a boot problem. Copying the code again will not repair it.

### A container is missing

Use this only when `--status` says `jetson-nano-backend` or `jetson-nano-frontend` does not exist. On a keyboard attached to the Jetson, change to the project folder printed by `--status` and run:

```bash
./scripts/run_backend_with_nvidia_runtime.sh
```

That recovery removes and recreates the backend, then starts the page. It uses the image already on the board. It does not build a new base image. If the script stops because the backend image is missing, stop and contact the person who built the original image. Do not start an image build at site.

## 7. What to send back if it fails

Send these five things. Do not delete containers, and do not run `systemctl restart jetson-dashboard`, while waiting for a reply.

1. The Jetson IP and the time on site.
2. The full terminal output of the command you ran.
3. The output of `--status`.
4. The output of `--logs` if the page is up but wrong, or if status looks healthy and the browser does not.
5. Whether `http://<JETSON_IP>/` opens, and a photo of Experiment Control and the USB Mount line if the page does open.
