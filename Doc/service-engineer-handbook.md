# Service engineer handbook — update the Jetson dashboard

Use this when a laptop has the new dashboard code and a Jetson Nano at site needs that code. You do not need to know Docker or Python. Follow the commands in order.

The laptop command is:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --yes
```

Replace `<JETSON_IP>` with the address of the board in front of you. Recent boards have used `192.168.0.211` and `192.168.1.10`. The address changes with the network. Do not reuse an old address without checking it.

## 1. What this update does

The dashboard is two programs on the Jetson:

- The page you open in a browser, on port 80. Address: `http://<JETSON_IP>/`
- The backend that talks to GPIO, the VFDs, the sensors, and the cameras, on port 8000. The page reaches it through `/api`.

A normal update replaces those two programs' code and restarts them. It does not change VFD IP addresses, GPIO pin numbers, camera devices, or the Docker images. It does not need internet on the Jetson.

Restarting the backend ends an experiment that is still recording. Stop the run from the dashboard before you update, unless the site has told you the run can be ended.

## 2. What you need before you start

- The laptop and the Jetson are on the same network.
- You know the Jetson IP. See section 4 if you do not.
- You can log in as user `saurabh` with the SSH key already installed on that board. This script does not ask for a password.
- You are in the project folder on the laptop, the folder that contains `scripts` and `frontend`.
- Node packages were installed once on that laptop (`frontend/node_modules` exists). Building the page does not need the Jetson to have internet.

Open a terminal on the laptop and go to the project folder first. Every command below is run there.

## 3. Do not do these things

These have already caused failed updates:

| Do not do this | Why |
| --- | --- |
| Copy files into `/home/saurabh/POC_Project_1` and assume the app changed | The running app reads one folder, the folder mounted into the backend container. On the older boards that folder is `/home/saurabh/Saurabh/Jetson_Nano_WebRTC_POC/jetson-nano-webrtc-dashboard`. Copying anywhere else leaves the old program running. The script finds the live folder itself. |
| Run `sudo systemctl stop jetson-dashboard` or `sudo systemctl restart jetson-dashboard` for a normal update | The boot service's stop action deletes the backend container (`docker rm -f`). If the following start fails, the site has no backend. |
| Run `docker rm` or `docker-compose down` to "stop the app" | Same result: the container is gone. Stop and start keep the container. |
| Rebuild the Docker image for a code change | The backend code is a shared folder. The page files are copied into the already built web container. A rebuild is slow, needs the base image, and is only for recovery when the container itself is missing. |
| Keep retrying after `Permission denied (publickey)` | The board is up, but this laptop's key is not on it. Retrying will not install the key. |
| Ignore `REMOTE HOST IDENTIFICATION HAS CHANGED` and edit SSH config by hand | A replaced board has a new fingerprint. Use `--new-board` once, and only after you have confirmed the IP is the Jetson you intend to update. |

A message like `tar: time stamp in the future` is the Jetson clock, which has no battery. It does not mean the copy failed.

## 4. Find the Jetson IP

On a monitor attached to the Jetson, open a terminal and run:

```bash
hostname -I
```

Use the first address. From the laptop, check that SSH reaches it:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
```

You should see both containers and, when the app is up, HTTP `200` for the page and the backend. Then open `http://<JETSON_IP>/` in a browser.

The first time this laptop sees a new board, SSH refuses the connection and the script tells you to add `--new-board`. Add it once:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status --new-board
```

Later commands to that same board do not need `--new-board`.

If the script says the login was refused, stop. The key for this laptop has to be added on the Jetson by whoever prepared the board. Port 22 can be open while the dashboard port 80 is still closed. SSH success is not the same thing as the page being up.

## 5. Check the app

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
```

Healthy output contains:

- `jetson-nano-backend` with status `Up`
- `jetson-nano-frontend` with status `Up`
- `page HTTP 200, backend HTTP 200`

Write down the line `Project folder:`. That is the only folder the running app reads.

If a container line says the container does not exist, do not deploy. Go to section 10.

## 6. Stop the app

Use this when the site asks you to take the dashboard down, or before a manual check.

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --stop
```

Expected result:

- The command ends with `Stopped`.
- `http://<JETSON_IP>/` does not open.
- Both containers still exist. They are stopped, not deleted.

The deploy command also stops the app itself before it replaces files. You do not have to stop it first unless you want the page down before the upload begins.

## 7. Deploy the code that is on this laptop

The script sends the files in this folder, including edits that were never committed. It prints the git branch and any local edits before it uploads. Read that list. It does not pull code on the Jetson.

If an experiment is recording, the script stops and tells you. Stop that run in the browser, then run the command again. If the site has accepted that the run will be ended, add `--yes`.

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --yes
```

What the script does, in order:

1. Logs in over SSH. It will not wait for a password.
2. Asks Docker which folder the backend container is using, and uses that folder.
3. Prints the laptop branch and local edits.
4. Refuses to continue if a run is recording, unless you passed `--yes`.
5. Builds the dashboard page on the laptop.
6. Packs `backend/app` and the built page. Mac archive metadata is left out so the Jetson tar does not see Apple files.
7. Saves the current backend and page on the Jetson under `.field_deploy_backup`, for one rollback.
8. Stops the page container, then the backend container.
9. Copies the new backend into the live folder and copies the new page into the web container.
10. Starts the backend, then the page.
11. Checks `http://<JETSON_IP>/` and `http://<JETSON_IP>/api/experiments/active`.

Expected last lines:

```text
[deploy] SUCCESS
[deploy] Open: http://<JETSON_IP>/
[deploy] Code folder on the Jetson: <the live folder>
```

Then, in a browser:

1. Open `http://<JETSON_IP>/`.
2. Confirm the page loads and Experiment Control does not sit forever on "Checking run…".
3. If you start a test run, refresh the browser. The same run should still show **Stop Run**. Refresh used to close the camera and the recording died. That is fixed only after this update is on the board.

The page can take up to half a minute to answer after the restart. The script already waits and retries.

## 8. Start the app again

Use this after `--stop`, when you did not deploy new code:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --start
```

Expected result: `SUCCESS`, and the browser opens the dashboard.

`--start` only starts containers that already exist. It will not recreate a deleted container.

## 9. Put the previous version back

The last successful deploy saved one previous copy. This returns to that copy and starts the app:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --rollback
```

This cannot jump back more than one update. If rollback says there is no saved backend, the previous deploy never finished the save step.

## 10. The page does not open

Run:

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --logs
```

Use the first matching row.

| What you see | What to do |
| --- | --- |
| SSH does not connect, or "No route to host" | Power, cable, and IP. The update cannot start. |
| `Permission denied` | Stop. This laptop's key is not on the board. |
| Host identification changed | Confirm the IP, then add `--new-board` once. |
| Both containers `Up`, page HTTP is not 200 | Run `--logs`. Leave the containers in place. Do not delete them. |
| Containers say `Exited` | Run `--start`. |
| Status says a container is missing | The container was removed. On a keyboard attached to the Jetson, `cd` to the project folder from section 5 and run `./scripts/run_backend_with_nvidia_runtime.sh`. That script deletes and recreates the backend, then starts the page. Use it only in this case. If the backend image is missing, it stops with an error and the board needs the person who built the original image. |
| Page opens, numbers and video stay empty | The update reached the board. This is a device or network issue (VFD, Waveshare unit, camera), not a failed copy. Run `--logs` and send the output. |
| Login works, but the script says it will not guess the folder | The backend container is missing, so there is no safe place to copy code. Recover the container first. |

A wrong Jetson clock does not by itself stop the page from opening. It does make experiment timestamps and the on-screen elapsed time wrong.

After a hard power cut, Docker or the SD card may not come back. If port 80 never opens and `--status` cannot see the containers, that is a boot problem. Re-copying the same code will not repair it.

## 11. Commands, short list

Run these on the laptop, from the project folder.

```bash
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --status
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --stop
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --yes
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --start
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --rollback
./scripts/deploy_to_jetson.sh --host <JETSON_IP> --logs
```

Add `--new-board` only for the first connection to a replaced Jetson.

Other flags, if a developer asks for them:

- `--user <name>` if the board login is not `saurabh`
- `--port <port>` if SSH is not on 22
- `--remote-dir <full path>` only when Docker cannot reveal the live folder and someone has confirmed the path
- `--skip-frontend-build` only when `frontend/dist` was just built and nothing in `frontend/src` changed after that

## 12. What to send back if it fails

Send these four things:

1. The Jetson IP and the time.
2. The full terminal output of the command you ran.
3. The output of `--status`.
4. Whether `http://<JETSON_IP>/` opens in the browser.

Do not delete containers, and do not run `systemctl restart jetson-dashboard`, while waiting for that reply.
