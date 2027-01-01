"""Offline refinement for benchmark-lbfgsb.mjs only. No application dependencies."""
import json
import sys
from time import perf_counter

import numpy as np
from scipy.optimize import minimize


def refine(case):
    bands = case["bands"]
    rate = case["rate"]
    w = np.tan(np.pi * np.array(case["hz"]) / rate)
    target = np.array(case["target"])
    weights = np.array(case["weights"])
    weights /= weights.sum()
    high = np.array([f["type"] == "HSC" for f in bands])[:, None]
    peak = np.array([f["type"] == "PK" for f in bands])[:, None]

    def response(params):
        # Analytic continuation of real magnitude squared. abs/conjugation
        # would discard the imaginary perturbations needed for derivatives.
        log_fc, gain, log_q = params.reshape(-1, 3).T[:, :, None]
        a = 10 ** (gain / 40)
        center = np.tan(np.pi * np.exp(log_fc) / rate)
        x = np.where(high, center / w, w / center)
        d = x / np.exp(log_q)
        r = (1 - x*x)**2
        pk = (r + (a*d)**2) / (r + (d/a)**2)
        shelf = a*a * ((a - x*x)**2 + a*d*d) / ((1 - a*x*x)**2 + a*d*d)
        return (10 / np.log(10)) * np.log(np.where(peak, pk, shelf))

    def objective(params):
        err = response(params).sum(axis=0) - target
        # Bands are independent before summation, so three evaluations
        # suffice for all Fc, gain and Q derivatives.
        jac = np.empty((params.size, err.size))
        for k in range(3):
            z = params.astype(complex)
            z[k::3] += 1e-20j
            jac[k::3] = response(z).imag / 1e-20
        return weights @ (err**2), jac @ (2 * weights * err)

    initial = np.array([[np.log(f["fc"]), f["gain"], np.log(f["q"])] for f in bands]).ravel()
    np.testing.assert_allclose(response(initial).sum(axis=0), case["seed"], atol=1e-7)
    # Check each partial independently against central differences outside timing.
    grad = objective(initial)[1]
    for i in range(initial.size):
        step = np.zeros_like(initial)
        step[i] = 1e-6
        delta = (response(initial + step) - response(initial - step)).sum(axis=0)
        numeric = weights @ (delta * (response(initial).sum(axis=0) - target)) / 1e-6
        np.testing.assert_allclose(grad[i], numeric, atol=1e-6, rtol=1e-5)

    bounds = []
    for fc, gain, q in case["bounds"]:
        bounds.extend([np.log(fc), gain, np.log(q)])
    start = perf_counter()
    result = minimize(objective, initial, jac=True, bounds=bounds, method="L-BFGS-B",
                      options={"maxiter": 350, "ftol": 1e-7})
    ms = (perf_counter() - start) * 1000
    values = result.x.reshape(-1, 3).copy()
    values[:, [0, 2]] = np.exp(values[:, [0, 2]])
    return dict(values=values.tolist(), ms=ms, iterations=result.nit,
                converged=result.success, stop=str(result.message))


if __name__ == "__main__":
    print(json.dumps([refine(case) for case in json.load(sys.stdin)], allow_nan=False))
