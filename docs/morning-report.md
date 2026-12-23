# The morning report

These are screenshots of the report FalseGreen wrote for our Linux run. The full page is about 9 MB and stays with the raw logs, outside this repository.

![Campaign summary: 47 planned candidates, 28 deferred with evidence, 7 local tests accepted, 5 paused, 7 pending](images/morning-report.jpg)

## How to read it

- **28 deferred with evidence.** No new test was accepted for these. The report keeps the reason for each one.
- **7 local tests accepted, cloud pending.** The new test failed on the changed code and passed on the original, and the verifier agent accepted it. SonarQube Cloud has not checked these seven.
- **5 paused and 7 pending.** This run did not finish its list. Free model limits ran out during some cases.

The span at the top is wall-clock time and is not our claim of unattended work. This report was made later than the [timestamped log of the same run](../runs/evidence/qualifying-6h-linux.json), which covers 6 h 43 m and the first 20 cases, so its counts are lower.

## One case

The existing 8 tests passed on both versions of the code. The added test fails when `<` becomes `<=`, and passes again on the original.

![Case calendar-22: 8 tests passed before, 1 of 9 fails on the changed code, 9 of 9 pass on the original](images/morning-report-case.jpg)
