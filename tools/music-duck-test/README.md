# Duck Music tests

Offline only: nothing here talks to Premiere.

    node --test tools/music-duck-test/music-duck.test.js

plan.js on its own, then panel.js and premiere.jsx end to end against fake-premiere.js. The two end-to-end runs read one real NAT clip from Ep 1 on the NAS and are skipped when it is not mounted.

    node tools/music-duck-test/ep1_offline.js <ep1-audio-all.json> <dip-analysis.json> <out folder> /usr/bin/python3

Runs the NAT detector and the planner on the Ep 1 export (/Volumes/ampdata/Peny/Claude/ducking-sample/) and compares the result with Lee's own dips. TUNE='{"FLOOR_UP":8}' tries other settings.
