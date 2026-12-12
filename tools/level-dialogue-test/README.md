# Level Dialogue tests (boost)

Offline only: nothing here talks to Premiere.

    python3 -m unittest discover -s tools/level-dialogue-test -p 'test_*.py'
    node --test tools/level-dialogue-test/level-dialogue.test.js

The first is analyse.py's Volume / Amplify split and a real quiet line from Ep 1. The second runs panel.js and premiere.jsx against fake-premiere.js, whose renders play clip gain, Amplify and Volume, with the real analyse.py. Both read Ep 1 footage on the NAS and skip those parts when it is not mounted.
