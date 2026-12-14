# Online-Mind2Web Official Live-Web Leaderboard (`cyclade_mcp`)

> **Timestamp**: `2026-12-12T23:25:50Z` · **Dataset**: `osunlp/Online-Mind2Web` (`300` tasks) · **Agent LLM**: `claude-sonnet-5-5` · **Judge**: Official OSU WebJudge (`claude-sonnet-5-5`) · **Backend**: `claude-cli (OAuth, ANTHROPIC_API_KEY unset)` · **Cloud Screenshots Sent by Agent**: `0`

## 1. Raw All-Tasks vs Accessible-Web Summary

| System | **Raw All-Tasks** | `Raw 95% CI` | Verified Anti-Bot / Dead | **Accessible-Web** | `Acc. 95% CI` | Avg Tokens | Raw Cost/Pass | Acc. Cost/Pass | P50 / P90 (s) | Avg Turns | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp`** | **61.0%** (183/300) | `[55.4, 66.3]` | **28** | **67.3%** (183/272) | `[61.5, 72.6]` | **187,561** | `$0.948` | `$0.934` | 25.0s / 70.6s | 13.2 | 0.0% |

## 2. Breakdown by Task Difficulty (`level`)

| Level | Raw Pass Rate | Verified Anti-Bot / Dead | Accessible-Web Pass Rate |
| :--- | :---: | :---: | :---: |
| `easy` | **81.2%** (65/80) | 3 | **84.4%** (65/77) |
| `hard` | **41.8%** (33/79) | 9 | **47.1%** (33/70) |
| `medium` | **60.3%** (85/141) | 16 | **68.0%** (85/125) |

# Auditable Anti-Bot / Dead-Site Evidence

> **Methodology (Strict Auditable Anti-Bot / Dead-Site Reporting)**:
> - Every raw task remains untouched in the JSONL trace (`Raw All-Tasks` is always shown alongside `Accessible-Web`).
> - A failed task is classified as `Anti-Bot / Dead` **only** when verifiable checkpoint URL, CAPTCHA/WAF block, or network/HTTP-404/5xx failure evidence is recorded alongside its saved PNG screenshot.
> - The exact same deterministic rule (`benchmarks/online-mind2web/antibot_audit.py`) is applied identically to every system.

## 1. Raw All-Tasks vs Accessible-Web Comparison

| System / Run | **Raw All-Tasks** | `Raw 95% CI` | Verified Anti-Bot / Dead | **Accessible-Web** | `Acc. 95% CI` | Raw Cost/Pass | Acc. Cost/Pass |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp (claude-sonnet-5-5)** | **61.0%** (183/300) | `[55.4, 66.3]` | **28** | **67.3%** (183/272) | `[61.5, 72.6]` | `$0.948` | `$0.934` |

## 2. Auditable Exclusion Proof Table (Screenshot + URL + Matched Evidence)

### cyclade_mcp (claude-sonnet-5-5) (`28` verifiable blocks)

| Task ID | Site | Category | Matched Evidence | Final URL | Proof Screenshot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `92a3d4236f167af4afdc08876a902ba6` | carmax.com | `judge_verified_antibot_or_dead` | `Ce site est inaccessible — ERR_HTTP2_PROTOCOL_ERROR (https://www.carmax.com/ and https://www.carmax.com/cars/tesla/model-3)` | `https://www.carmax.com/` | [`proofs/92a3d4236f167af4afdc08876a902ba6.png`](../../proofs/92a3d4236f167af4afdc08876a902ba6.png) |
| `8f2611047de227a2ca8bda13f6e2e5fb_110325` | carvana.com | `judge_verified_antibot_or_dead` | `Sorry, you have been blocked — You are unable to access carvana.com` | `https://www.carvana.com/` | [`proofs/8f2611047de227a2ca8bda13f6e2e5fb_110325.png`](../../proofs/8f2611047de227a2ca8bda13f6e2e5fb_110325.png) |
| `123e8c2fc453f55fadd1d0b9aaf94df4` | kbb.com | `judge_verified_antibot_or_dead` | `Access Denied - "You don't have permission to access "http://www.kbb.com/" on this server. Reference #18.bfec655f.1797115167.1db40b1b https://errors.edgesuite.net/18.bfec655f.17971` | `https://www.kbb.com/` | [`proofs/123e8c2fc453f55fadd1d0b9aaf94df4.png`](../../proofs/123e8c2fc453f55fadd1d0b9aaf94df4.png) |
| `644a856c3897665e475e0dce50bf217d` | amazon.com | `judge_verified_antibot_or_dead` | `Amazon checkpoint page (/checkpoint/continue) showing "Check the box to continue." with an "I am human" checkbox and a disabled "Continue shopping" button` | `https://www.amazon.com/checkpoint/continue?token=v1.m856WsMrXe9ljSWvkuJd...` | [`proofs/644a856c3897665e475e0dce50bf217d.png`](../../proofs/644a856c3897665e475e0dce50bf217d.png) |
| `62f1626ce249c31098854f8b38bdd6cf_110325` | microcenter.com | `judge_verified_antibot_or_dead` | `Sorry, you have been blocked — You are unable to access microcenter.com` | `https://www.microcenter.com/` | [`proofs/62f1626ce249c31098854f8b38bdd6cf_110325.png`](../../proofs/62f1626ce249c31098854f8b38bdd6cf_110325.png) |
| `79f0bd7df6e685f30f20025cc6755c0a_110325` | microcenter.com | `judge_verified_antibot_or_dead` | `Sorry, you have been blocked — You are unable to access microcenter.com` | `https://www.microcenter.com/` | [`proofs/79f0bd7df6e685f30f20025cc6755c0a_110325.png`](../../proofs/79f0bd7df6e685f30f20025cc6755c0a_110325.png) |
| `f27c0a7b8b0bb33d37698dff227fc8d7` | kbb.com | `judge_verified_antibot_or_dead` | `Access Denied - You don't have permission to access "http://www.kbb.com/car-finder/" on this server. Reference #18.b6ec655f.1797115181.fb3ff758 https://errors.edgesuite.net/...` | `https://www.kbb.com/car-finder/` | [`proofs/f27c0a7b8b0bb33d37698dff227fc8d7.png`](../../proofs/f27c0a7b8b0bb33d37698dff227fc8d7.png) |
| `8fdec8eeffd3491e6526cc78c028120b` | carmax.com | `judge_verified_antibot_or_dead` | `Chrome error page "Ce site est inaccessible" with ERR_HTTP2_PROTOCOL_ERROR for https://www.carmax.com/cars` | `https://www.carmax.com/cars` | [`proofs/8fdec8eeffd3491e6526cc78c028120b.png`](../../proofs/8fdec8eeffd3491e6526cc78c028120b.png) |
| `816851ff92ff0219acf4364dcc2c4692_070826` | jcpenney.com | `judge_verified_antibot_or_dead` | `We Are Currently Unable to Provide a Shopping Experience for This Country - Please try again later` | `https://www.jcpenney.com/` | [`proofs/816851ff92ff0219acf4364dcc2c4692_070826.png`](../../proofs/816851ff92ff0219acf4364dcc2c4692_070826.png) |
| `e7301bb694871429bf2eb36c3a72186c_110325` | jcpenney.com | `judge_verified_antibot_or_dead` | `We Are Currently Unable to Provide a Shopping Experience for This Country. Please try again later` | `https://www.jcpenney.com/` | [`proofs/e7301bb694871429bf2eb36c3a72186c_110325.png`](../../proofs/e7301bb694871429bf2eb36c3a72186c_110325.png) |
| `905cb53061c33aa2d77e485fe1fca516` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/dermatology-directory?zip=10019&distance=10` | [`proofs/905cb53061c33aa2d77e485fe1fca516.png`](../../proofs/905cb53061c33aa2d77e485fe1fca516.png) |
| `26a0e5c21c145dd8448aa92f35bec5ea` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/` | [`proofs/26a0e5c21c145dd8448aa92f35bec5ea.png`](../../proofs/26a0e5c21c145dd8448aa92f35bec5ea.png) |
| `070c907d34a4ce71dfdbea38f9c5d4d8` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/pediatric-dentistry-directory/ca-california...` | [`proofs/070c907d34a4ce71dfdbea38f9c5d4d8.png`](../../proofs/070c907d34a4ce71dfdbea38f9c5d4d8.png) |
| `43a1ca251f11c6b0bdd0379766cc49e6` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/neurosurgery-directory` | [`proofs/43a1ca251f11c6b0bdd0379766cc49e6.png`](../../proofs/43a1ca251f11c6b0bdd0379766cc49e6.png) |
| `9c97bab9c2abfb90a426cbe9addae8d0_110325` | michaels.com | `judge_verified_antibot_or_dead` | `Access Denied — You don't have permission to access "http://www.michaels.com/order-status" on this server. Reference #18.a8c44d17.1797116223.9d9e6cd https://errors.edgesuite.net/18` | `https://www.michaels.com/order-status` | [`proofs/9c97bab9c2abfb90a426cbe9addae8d0_110325.png`](../../proofs/9c97bab9c2abfb90a426cbe9addae8d0_110325.png) |
| `a0a18ca6a3529f3e97c771aadd42d3a0_110325` | jcpenney.com | `judge_verified_antibot_or_dead` | `We Are Currently Unable to Provide a Shopping Experience for This Country. Please try again later` | `https://www.jcpenney.com/` | [`proofs/a0a18ca6a3529f3e97c771aadd42d3a0_110325.png`](../../proofs/a0a18ca6a3529f3e97c771aadd42d3a0_110325.png) |
| `e7f6cca9a8875f98fee3b711ead3a444_110325` | tumblr.com | `captcha_challenge` | `CAPTCHA block` | `https://www.tumblr.com/taylorswift/likes?redirect_to=%2Ftaylorswift%2Fli...` | [`proofs/e7f6cca9a8875f98fee3b711ead3a444_110325.png`](../../proofs/e7f6cca9a8875f98fee3b711ead3a444_110325.png) |
| `7fff82864f21ddeccf4104a220892824` | google.com | `judge_verified_antibot_or_dead` | `I'm not a robot" reCAPTCHA; "Our systems have detected unusual traffic from your computer network. This page checks to see if it's really you sending the requests, and not a robot.` | `https://www.google.com/sorry/index?continue=https://www.google.com/searc...` | [`proofs/7fff82864f21ddeccf4104a220892824.png`](../../proofs/7fff82864f21ddeccf4104a220892824.png) |
| `c0fa2c0e622971955cabf5bcf7b777e8` | apartments.com | `judge_verified_antibot_or_dead` | `Access Denied - "You don't have permission to access "http://www.apartments.com/" on this server." Reference #18.8a051702.1797113935.efff4ec (errors.edgesuite.net)` | `https://www.apartments.com/` | [`proofs/c0fa2c0e622971955cabf5bcf7b777e8.png`](../../proofs/c0fa2c0e622971955cabf5bcf7b777e8.png) |
| `d7c955b47af68e01766fa86d0bee08a7` | apartments.com | `judge_verified_antibot_or_dead` | `Access Denied - "You don't have permission to access "http://www.apartments.com/" on this server. Reference #18.8a051702.1797113948.f001656 https://errors.edgesuite.net/18.8a051702` | `https://www.apartments.com/` | [`proofs/d7c955b47af68e01766fa86d0bee08a7.png`](../../proofs/d7c955b47af68e01766fa86d0bee08a7.png) |
| `e9f4dfc67e0e6aa37f05f7cc5aa7428c` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/pediatrics-directory?zip=90028` | [`proofs/e9f4dfc67e0e6aa37f05f7cc5aa7428c.png`](../../proofs/e9f4dfc67e0e6aa37f05f7cc5aa7428c.png) |
| `3ae28b3c440efe87dc700480b78ac608` | healthgrades.com | `judge_verified_antibot_or_dead` | `This page is not available in your area. Our servers have detected that you are accessing this site from a restricted area. This content is not available in your current region.` | `https://www.healthgrades.com/dentist-directory/wa-washington/bothell` | [`proofs/3ae28b3c440efe87dc700480b78ac608.png`](../../proofs/3ae28b3c440efe87dc700480b78ac608.png) |
| `c43a7dccf5c44f7b45a821e712dd1970` | healthline.com | `judge_verified_antibot_or_dead` | `403 ERROR The request could not be satisfied. Request blocked. We can't connect to the server for this app or website at this time. Generated by cloudfront (CloudFront)` | `https://www.healthline.com/newsletter-subscription` | [`proofs/c43a7dccf5c44f7b45a821e712dd1970.png`](../../proofs/c43a7dccf5c44f7b45a821e712dd1970.png) |
| `c073ac1bcf40f84c599affc97edbc396` | apartments.com | `judge_verified_antibot_or_dead` | `Access Denied - You don't have permission to access "http://www.apartments.com/" on this server. Reference #18.8a051702.1797114135.f01df24 https://errors.edgesuite.net/...` | `https://www.apartments.com/` | [`proofs/c073ac1bcf40f84c599affc97edbc396.png`](../../proofs/c073ac1bcf40f84c599affc97edbc396.png) |
| `afcebfed28bea091d58f49ea6cb8194b` | cvs.com | `judge_verified_antibot_or_dead` | `CVS.com® is not available to customers or patients who are located outside of the United States or U.S. territories. We apologize for any inconvenience.` | `https://www.cvs.com/` | [`proofs/afcebfed28bea091d58f49ea6cb8194b.png`](../../proofs/afcebfed28bea091d58f49ea6cb8194b.png) |
| `d730f4ff450da1bd60a836163736ef6a_110325` | backcountry.com | `judge_verified_antibot_or_dead` | `BACKCOUNTRY IS NOT AVAILABLE TO CUSTOMERS BASED IN THIS REGION — Due to GDPR regulations, Backcountry.com is not available to customers located in the European Union.` | `https://static.backcountry.com/eu/bc_eu.html` | [`proofs/d730f4ff450da1bd60a836163736ef6a_110325.png`](../../proofs/d730f4ff450da1bd60a836163736ef6a_110325.png) |
| `c8c1ff115879b3afd14280beb1559b13` | 4shared.com | `judge_verified_antibot_or_dead` | `Ce site est inaccessible — www.4shared.com n'autorise pas la connexion. ERR_CONNECTION_REFUSED` | `https://www.4shared.com/` | [`proofs/c8c1ff115879b3afd14280beb1559b13.png`](../../proofs/c8c1ff115879b3afd14280beb1559b13.png) |
| `636b07af4dd97c1793733db1fd1b90b8_110325` | jcpenney.com | `judge_verified_antibot_or_dead` | `We Are Currently Unable to Provide a Shopping Experience for This Country. Please try again later` | `https://www.jcpenney.com/s/evening%20bags%20gold%20satin` | [`proofs/636b07af4dd97c1793733db1fd1b90b8_110325.png`](../../proofs/636b07af4dd97c1793733db1fd1b90b8_110325.png) |


