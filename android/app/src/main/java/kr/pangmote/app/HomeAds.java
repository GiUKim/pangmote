package kr.pangmote.app;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

/**
 * The app's one ad (2026-12-18, the user's request): a Google AdMob anchored adaptive banner (the large kind, which
 * Google now advises: 50-150 dp, at most a fifth of the screen's height) under the list of PCs, and
 * nowhere else. Never while a PC is open: a session takes the whole screen, and the banner is destroyed when one opens
 * (no ad requests, no refreshes, no network of the ad's while the picture runs), made anew back on the list.
 * - Its box stays GONE until an ad has loaded, and goes again when one fails or the phone is offline: the list then has
 *   the whole screen, with no empty space where an ad would be. A failed load is tried again while the list is on screen,
 *   after 1 minute, doubling to 30.
 * - Hidden (not destroyed) while the list's page shows a sheet of its own or the keyboard is up: the sheet's buttons and
 *   the keyboard must not sit right on top of an ad.
 * - Consent (Google's User Messaging Platform): asked when the list is on screen, never over a session (a QR code may
 *   open one at start). Where the law asks for it (the EEA, the UK, Switzerland) the form of the message the publisher
 *   set up in AdMob is shown once; ads are requested only once canRequestAds() says so. The list offers "privacy choices"
 *   when UMP says the person must be able to change their answer (privacyRequired).
 * - Debug builds request Google's own test unit only, never the real one (BuildConfig.DEBUG).
 */
final class HomeAds {
    /** Google's test banner: every debug build (the CI's test APK too) shows test ads only. */
    static final String TEST_UNIT = "ca-app-pub-3940256099942544/9214589741";
    /** The real unit (home_bottom_banner), for release builds only. */
    static final String UNIT = "ca-app-pub-1033716440116670/8015586658";

    static String unit() { return BuildConfig.DEBUG ? TEST_UNIT : UNIT; }

    private static final long RETRY_FIRST = 60_000, RETRY_MAX = 30 * 60_000;

    private final Activity act;
    private final FrameLayout box;
    private final Runnable privacyChanged;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private ConsentInformation consent;
    private boolean asked;          // the consent form was looked at in this run
    private boolean started;        // MobileAds.initialize called
    private boolean onList = true;  // the list of PCs is on screen (no session)
    private boolean sheet, keyboard;
    private boolean resumed = true;
    private volatile boolean privacy;
    private AdView view;
    private boolean loaded;
    private int widthDp;
    private long retryIn = RETRY_FIRST, notBefore;
    private final Runnable retry = this::update;

    HomeAds(Activity act, FrameLayout box, Runnable privacyChanged) {
        this.act = act;
        this.box = box;
        this.privacyChanged = privacyChanged;
        box.setVisibility(View.GONE);
    }

    /** At the activity's start: what the person said before counts at once; UMP is asked what applies now. */
    void start() {
        consent = UserMessagingPlatform.getConsentInformation(act);
        consent.requestConsentInfoUpdate(act, new ConsentRequestParameters.Builder().build(),
            () -> ui.post(this::consentKnown),
            error -> ui.post(this::consentKnown)); // offline or refused: what was known before still holds
        if (consent.canRequestAds()) begin();
        update();
    }

    private void consentKnown() {
        notePrivacy();
        askIfNeeded();
        begin();
        update();
    }

    /** The consent form, once per run, only over the list (it shows itself only where it is required and not yet answered). */
    private void askIfNeeded() {
        if (asked || !onList || !resumed || consent == null || act.isFinishing() || act.isDestroyed()) return;
        asked = true;
        UserMessagingPlatform.loadAndShowConsentFormIfRequired(act, error -> {
            notePrivacy();
            begin();
            update();
        });
    }

    private void begin() {
        if (started || consent == null || !consent.canRequestAds()) return;
        started = true;
        // Off the main thread, as Google advises: initializing takes a while the first time.
        new Thread(() -> MobileAds.initialize(act.getApplicationContext(), status -> { }), "ads-init").start();
    }

    private void notePrivacy() {
        boolean p = consent != null
            && consent.getPrivacyOptionsRequirementStatus() == ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED;
        if (p != privacy) {
            privacy = p;
            privacyChanged.run();
        }
    }

    /** Whether the list should offer "privacy choices" (any thread). */
    boolean privacyRequired() { return privacy; }

    /** The list's "privacy choices": UMP's own form; the answer applies to the next ad. */
    void showPrivacy() {
        if (consent == null || !onList) return;
        UserMessagingPlatform.showPrivacyOptionsForm(act, error -> {
            notePrivacy();
            drop(); // the next ad is requested under the new answer
            begin();
            update();
        });
    }

    /** The list on screen (true) or a session (false). */
    void onList(boolean on) {
        onList = on;
        if (on) askIfNeeded();
        else drop();
        update();
    }

    void sheet(boolean open) { sheet = open; update(); }

    void keyboard(boolean up) {
        if (up == keyboard) return;
        keyboard = up;
        update();
    }

    /** The width changed (the phone turned or unfolded): an anchored adaptive banner is made for one width. */
    void resized() {
        if (view != null && widthDp != currentWidthDp()) drop();
        update(); // also the first layout: the banner waits for the list's width
    }

    void pause() {
        resumed = false;
        if (view != null) view.pause();
        ui.removeCallbacks(retry);
    }

    void resume() {
        resumed = true;
        if (view != null) view.resume();
        askIfNeeded();
        update();
    }

    void destroy() {
        ui.removeCallbacksAndMessages(null);
        drop();
    }

    /** Brings the banner in step with the screen: made, shown, hidden or destroyed. */
    private void update() {
        ui.removeCallbacks(retry);
        if (!onList || !started || consent == null || !consent.canRequestAds() || act.isFinishing() || act.isDestroyed()) {
            drop();
            return;
        }
        if (view == null && resumed) {
            long wait = notBefore - SystemClock.uptimeMillis();
            if (wait <= 0) load();
            else ui.postDelayed(retry, wait);
        }
        box.setVisibility(loaded && !sheet && !keyboard ? View.VISIBLE : View.GONE);
    }

    private void load() {
        int w = currentWidthDp();
        if (w <= 0) return;
        widthDp = w;
        AdView v = new AdView(act);
        v.setAdUnitId(unit());
        v.setAdSize(AdSize.getLargeAnchoredAdaptiveBannerAdSize(act, w));
        v.setAdListener(new AdListener() {
            @Override
            public void onAdLoaded() {
                if (view != v) return;
                loaded = true;
                retryIn = RETRY_FIRST;
                update();
            }

            @Override
            public void onAdFailedToLoad(LoadAdError error) {
                if (view != v) return;
                drop(); // no fill, offline, refused: the list keeps the whole screen
                notBefore = SystemClock.uptimeMillis() + retryIn;
                retryIn = Math.min(retryIn * 2, RETRY_MAX);
                update();
            }
        });
        view = v;
        loaded = false;
        box.addView(v, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER_HORIZONTAL));
        v.loadAd(new AdRequest.Builder().build());
    }

    private void drop() {
        if (view != null) {
            box.removeView(view);
            view.destroy();
            view = null;
        }
        loaded = false;
        box.setVisibility(View.GONE);
    }

    /** The width the list has, in dp (the box is as wide as the list, also while it is hidden). */
    private int currentWidthDp() {
        DisplayMetrics dm = act.getResources().getDisplayMetrics();
        View list = (View) box.getParent();
        return list == null ? 0 : (int) (list.getWidth() / dm.density); // 0 until the list is laid out; never wider than it
    }
}
