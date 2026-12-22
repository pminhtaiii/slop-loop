def apply_discount(cents, code):
    return cents * 90 // 100 if code == "SAVE10" else cents
