from orders import Store
from pricing import price


def test_regular_orders():
    store = Store()
    assert store.checkout([500, 500]) == 1000
    assert store.checkout([300], "UNKNOWN") == 300
    assert store.orders == [1000, 300]


def test_quote():
    assert price([100], "SAVE10") == 90
