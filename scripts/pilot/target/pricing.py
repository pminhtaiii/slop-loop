from discounts import apply_discount


def price(items, code=None):
    return apply_discount(sum(items), code)
