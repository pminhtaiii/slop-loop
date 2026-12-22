# Calculator check costs on Docker Desktop

Measured on 2026-12-18 for [#544](https://github.com/pminhtaiii/slop-loop/issues/544) and [#545](https://github.com/pminhtaiii/slop-loop/issues/545), from development `11989c98`. The largest single Docker call was `start --attach`. With normal image caches, most time was outside pytest. Keep fresh containers and remove the redundant view write. The measurements give no reason to relax ownership checks, skip cleanup or retain a writable helper between checks.

## Docker lifecycle

Windows host, Node 24.14.0, Docker Desktop Linux x86_64 engine and CLI 29.9.2, 20 logical CPUs visible to the engine. The local Python 3.12 slim image used pytest 8.3.4, iniconfig 2.0.0, packaging 24.2 and pluggy 1.5.0. The fixture image ID was `sha256:abfe9df6a3c415c92d63f666e2bc4f6d889d37969d1518c88ade228b007982af`. Its two Calculator tests checked that dividing six by two returns three and a zero divisor raises ValueError.

Five pairs used the same image, fresh containers and identical tests. Cold means Python read source with `PYTHONPYCACHEPREFIX` pointing to an empty location. Warm means the interpreter could read the image's installed bytecode. Both disabled bytecode writes, pytest capture and the pytest cache provider. The daemon stayed up and the image was local throughout. These figures exclude image pulls, daemon boot and model or approval waits.

| Operation in ms, median (min–max) | Cold | Warm |
| --- | ---: | ---: |
| Separate CLI probe, docker --version | 56 (54–59) | 57 (53–78) |
| Create | 150 (116–176) | 123 (115–167) |
| Inspect created state | 82 (76–103) | 83 (73–93) |
| Start with attach through exit | 679 (651–743) | 401 (377–441) |
| ↳ pytest import through return | 433 (427–478) | 135 (130–141) |
| ↳ Remainder of attached call | 242 (224–265) | 267 (247–300) |
| Wait for exit code | 82 (69–91) | 79 (75–85) |
| Remove | 105 (90–151) | 127 (97–139) |
| Confirm absence | 71 (68–98) | 77 (65–158) |
| **Create through confirmed absence** | **1180 (1168–1234)** | **926 (863–972)** |

The driver used [createArguments](../src/foundation/docker-controller-argv.ts) with a pinned image, no pulls, no network, read-only root, UID/GID 1000, all capabilities dropped, no new privileges, one CPU, 512 MiB and 128 PIDs. Fixture files were baked into the image. No host mount, workspace volume, credentials or provider were needed. This isolated CLI costs from the production journal, volume provisioning and repository validation.

For each subprocess the driver took a difference of Node performance.now() readings. Inside Python it used time.monotonic() around importing pytest and calling pytest.main. The attached remainder includes process launch, interpreter startup, transport and shutdown. Normal exit requires no separate stop. The production [start, wait and cleanup sequence](../src/foundation/docker-spawn.ts) uses force removal on timeout, so stop cannot be isolated there either. Totals sum disjoint calls per sample, excluding the CLI probe and both nested rows. Each call already includes CLI overhead.

In five further pairs with ordinary bytecode, the first check after five seconds idle took 810 ms (796–889) and the immediate repeat 818 ms (789–891). Running the production SNAPSHOT_SCRIPT against the same two files and validating two entries gave 720 ms (660–762) and 703 ms (690–799) respectively. Its attached call took 239 ms (220–264) and 252 ms (242–266). Even a small read helper spends most of its lifecycle outside that call.

All 30 successful runs returned exit 0. A deliberately wrong expected quotient returned exit 1 and removal plus absence confirmation took 106 + 70 ms. A 30-second sleep exceeded the 1800 ms client timeout after 1812 ms. Inspect still reported running, then force removal took 142 ms and confirmation 63 ms. Every run removed only its full container ID in a finally block, checked the returned ID and required a subsequent inspect to report that ID missing. An initial calibration with capture enabled failed because pytest needed a writable temporary directory. It was cleaned up and excluded.

## Admission comparison

Run `node --test --test-name-pattern="three baseline" tests/runtime/contract/command-view-owner-binding.test.ts`. The same recording controller and Calculator inputs exercised three baseline and three verification admissions per process, with no reuse. Five fresh Node processes per revision measured the sum of six admissions, excluding fixture setup.

| Version | Writes per six admissions | Median ms (min–max) |
| --- | ---: | ---: |
| Original two publications | 12 | 113.17 (110.63–127.32) |
| Metadata preview then bound publication | 6 | 94.10 (85.45–107.58) |

The preview still reads and validates a snapshot. Publication independently checks the owner facts against current state. The recording controller performs no real volume I/O, so the lower elapsed time covers admission logic under local load. An earlier intermediate build measured 115.00 ms (89.76–132.84) during concurrent typechecking. The reliable improvement is the write count reduction. Neither experiment estimates the speedup of the earlier live Studio session.
