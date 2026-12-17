"""Exact 500 mirror -> sale board names reviewed in job 154011462117."""
PAIRS = (('斯普利特海杜克', '斯海杜克'), ('古比斯', '库奥皮奥'), ('林肯红魔', '红色小鬼'))


def install(aliases, ids):
    for mirror, board in PAIRS:
        if ids.get(mirror) is not None and ids.get(board) is not None and ids[mirror] != ids[board]:
            continue
        if mirror not in aliases and board not in aliases:
            aliases[mirror] = board
