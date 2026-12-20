from discounts import apply_discount
from pricing import price


class Store:
    def __init__(self):
        self.orders = []

    def checkout(self, items, code=None):
        total = apply_discount(price(items, code), code)
        self.orders.append(total)
        return total
