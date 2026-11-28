package cn.shiji.journal;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONArray;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native, modal photo viewer. All public methods are called on the UI thread. */
public final class PhotoViewer {
    private final Activity activity;
    private final OriginalPhotos originals;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ArrayList<String> ids = new ArrayList<>();
    private Dialog dialog;
    private ZoomImage image;
    private TextView counter, status, previous, next;
    private int index;
    private volatile int generation;
    private boolean closed;

    public PhotoViewer(Activity activity, OriginalPhotos originals) {
        this.activity = activity;
        this.originals = originals;
    }

    public boolean isShowing() { return dialog != null && dialog.isShowing(); }

    public void show(String jsonIds, String clickedId) {
        if (closed || clickedId == null || originals.describe(clickedId) == null) return;
        dismiss();
        ids.clear();
        HashSet<String> unique = new HashSet<>();
        try {
            JSONArray list = new JSONArray(jsonIds);
            for (int i = 0; i < list.length(); i++) {
                Object item = list.opt(i);
                if (item instanceof String && unique.add((String) item) && originals.describe((String) item) != null)
                    ids.add((String) item);
            }
        } catch (Exception ignored) {}
        if (!ids.contains(clickedId)) ids.add(clickedId);
        index = ids.indexOf(clickedId);

        final Dialog current = new Dialog(activity, android.R.style.Theme_Material_NoActionBar);
        dialog = current;
        current.requestWindowFeature(Window.FEATURE_NO_TITLE);
        FrameLayout root = new FrameLayout(activity);
        root.setBackgroundColor(Color.BLACK);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsetsIgnoringVisibility(
                        android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            }
            return insets;
        });
        image = new ZoomImage(activity);
        image.setContentDescription("照片原图，双指缩放，单指拖动");
        root.addView(image, new FrameLayout.LayoutParams(-1, -1));
        status = label("", 16);
        root.addView(status, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));

        counter = label("", 16);
        counter.setSingleLine(true);
        counter.setAutoSizeTextTypeUniformWithConfiguration(12, 16, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
        FrameLayout.LayoutParams title = new FrameLayout.LayoutParams(dp(132), dp(48), Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        title.topMargin = dp(8);
        root.addView(counter, title);

        TextView exit = control("×", "关闭照片");
        FrameLayout.LayoutParams close = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.END);
        close.topMargin = dp(8);
        close.setMarginEnd(dp(8));
        root.addView(exit, close);
        exit.setOnClickListener(v -> dismiss());

        // Five equal-width, non-overlapping controls share a single fixed row.
        // Width is capped on wide screens and remains responsive on narrow screens.
        LinearLayout toolbar = new LinearLayout(activity) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(View.MeasureSpec.getSize(widthSpec), dp(360));
                super.onMeasure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec);
            }
        };
        toolbar.setOrientation(LinearLayout.HORIZONTAL);
        toolbar.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        toolbar.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams bottom = new FrameLayout.LayoutParams(-1, dp(48), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        bottom.bottomMargin = dp(12);
        bottom.leftMargin = bottom.rightMargin = dp(4);
        root.addView(toolbar, bottom);

        previous = control("‹", "上一张照片");
        addTool(toolbar, previous);
        previous.setOnClickListener(v -> { if (index > 0) { index--; load(); } });

        TextView minus = control("−", "缩小照片");
        addTool(toolbar, minus);
        minus.setOnClickListener(v -> image.zoomBy(0.8f));

        TextView fit = control("适应", "适应屏幕");
        fit.setTextSize(14);
        addTool(toolbar, fit);
        fit.setOnClickListener(v -> image.resetFit());

        TextView plus = control("+", "放大照片");
        addTool(toolbar, plus);
        plus.setOnClickListener(v -> image.zoomBy(1.25f));

        next = control("›", "下一张照片");
        addTool(toolbar, next);
        next.setOnClickListener(v -> { if (index + 1 < ids.size()) { index++; load(); } });

        current.setContentView(root);
        current.setOnDismissListener(d -> { if (dialog == current) clear(); });
        Window window = current.getWindow();
        if (window != null) {
            window.setBackgroundDrawableResource(android.R.color.black);
            window.setStatusBarColor(Color.BLACK);
            window.setNavigationBarColor(Color.BLACK);
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            window.getDecorView().setSystemUiVisibility(0);
            // Exactly one explicit insets owner; older SDKs fit the decor.
            if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false);
        }
        current.show();
        if (window != null) window.setLayout(-1, -1);
        root.requestApplyInsets();
        load();
    }

    private TextView label(String text, int size) {
        TextView label = new TextView(activity);
        label.setText(text);
        label.setTextColor(Color.WHITE);
        label.setTextSize(size);
        label.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(22));
        bg.setColor(0xB5232323);
        label.setBackground(bg);
        return label;
    }

    private TextView control(String text, String description) {
        TextView control = label(text, 30);
        control.setContentDescription(description);
        control.setFocusable(true);
        control.setSingleLine(true);
        control.setAutoSizeTextTypeUniformWithConfiguration(12, 30, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
        return control;
    }

    private void addTool(LinearLayout row, TextView button) {
        // Keep the two-character fit label smaller than the glyph buttons.
        if ("适应".contentEquals(button.getText())) button.setAutoSizeTextTypeUniformWithConfiguration(
                12, 16, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
        LinearLayout.LayoutParams cell = new LinearLayout.LayoutParams(0, -1, 1);
        cell.leftMargin = cell.rightMargin = dp(2);
        row.addView(button, cell);
    }

    private int dp(float size) { return Math.round(size * activity.getResources().getDisplayMetrics().density); }

    private void load() {
        final int request = ++generation;
        final String id = ids.get(index);
        image.setPhoto(null);
        counter.setText((index + 1) + " / " + ids.size());
        previous.setVisibility(ids.size() > 1 ? View.VISIBLE : View.GONE);
        next.setVisibility(ids.size() > 1 ? View.VISIBLE : View.GONE);
        previous.setEnabled(index > 0);
        previous.setAlpha(index > 0 ? 1f : .4f);
        next.setEnabled(index + 1 < ids.size());
        next.setAlpha(index + 1 < ids.size() ? 1f : .4f);
        status.setText("正在加载原图…");
        status.setVisibility(View.VISIBLE);

        worker.execute(() -> {
            if (generation != request) return;
            Bitmap decoded = null;
            try { decoded = originals.viewerBitmap(id); }
            catch (Exception | OutOfMemoryError ignored) {}
            final Bitmap result = decoded;
            activity.runOnUiThread(() -> {
                if (generation != request || dialog == null) {
                    if (result != null) result.recycle();
                    return;
                }
                image.setPhoto(result);
                if (result == null) {
                    status.setText("无法预览此照片");
                } else {
                    status.setVisibility(View.GONE);
                }
            });
        });
    }

    private void clear() {
        generation++;
        if (image != null) image.setPhoto(null);
        dialog = null;
        image = null;
        counter = status = previous = next = null;
        ids.clear();
    }

    public void dismiss() {
        Dialog old = dialog;
        if (old != null) { clear(); old.dismiss(); }
    }

    public void close() {
        dismiss();
        closed = true;
        worker.shutdownNow();
    }

    /** Only the drawable matrix is transformed. Screen controls are sibling views. */
    private static final class ZoomImage extends ImageView {
        private final Matrix matrix = new Matrix();
        private final ScaleGestureDetector scaleDetector;
        private final GestureDetector tapDetector;
        private Bitmap photo;
        private float base = 1, zoom = 1, x, y;
        private float lastX, lastY, focusX, focusY;
        private int active = -1;

        ZoomImage(Activity context) {
            super(context);
            setScaleType(ScaleType.MATRIX);
            setBackgroundColor(Color.BLACK);
            scaleDetector = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                @Override public boolean onScaleBegin(ScaleGestureDetector d) {
                    focusX = d.getFocusX(); focusY = d.getFocusY();
                    return photo != null;
                }
                @Override public boolean onScale(ScaleGestureDetector d) {
                    // Anchor the pixel under the prior pinch center at the current
                    // pinch center, allowing simultaneous two-finger translation.
                    float newX = d.getFocusX(), newY = d.getFocusY();
                    scaleAt(d.getScaleFactor(), focusX, focusY, newX, newY);
                    focusX = newX; focusY = newY;
                    return true;
                }
            });
            scaleDetector.setQuickScaleEnabled(false);
            scaleDetector.setStylusScaleEnabled(false);
            tapDetector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
                @Override public boolean onDown(MotionEvent e) { return true; }
                @Override public boolean onDoubleTap(MotionEvent e) {
                    if (photo != null) scaleAt(zoom > 1.01f ? 1f / zoom : 2.5f, e.getX(), e.getY(), e.getX(), e.getY());
                    return true;
                }
            });
        }

        void setPhoto(Bitmap bitmap) {
            photo = bitmap;
            // The matrix uses decoded pixels, not dp-scaled drawable dimensions.
            if (bitmap != null) bitmap.setDensity(Bitmap.DENSITY_NONE);
            setImageBitmap(bitmap);
            zoom = 1;
            if (bitmap != null) fit(getWidth(), getHeight());
        }

        private void fit(int width, int height) {
            if (photo == null || width <= 0 || height <= 0) return;
            base = Math.min((float) width / photo.getWidth(), (float) height / photo.getHeight());
            x = (width - photo.getWidth() * base * zoom) / 2;
            y = (height - photo.getHeight() * base * zoom) / 2;
            applyMatrix();
        }

        @Override protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            super.onSizeChanged(w, h, oldw, oldh);
            if (photo == null || w <= 0 || h <= 0) return;
            if (oldw <= 0 || oldh <= 0) { fit(w, h); return; }
            float centerX = (oldw / 2f - x) / (base * zoom), centerY = (oldh / 2f - y) / (base * zoom);
            base = Math.min((float) w / photo.getWidth(), (float) h / photo.getHeight());
            x = w / 2f - centerX * base * zoom;
            y = h / 2f - centerY * base * zoom;
            applyMatrix();
        }

        void zoomBy(float factor) {
            scaleAt(factor, getWidth() / 2f, getHeight() / 2f, getWidth() / 2f, getHeight() / 2f);
        }

        void resetFit() {
            zoom = 1;
            fit(getWidth(), getHeight());
        }

        private void scaleAt(float factor, float oldX, float oldY, float newX, float newY) {
            if (photo == null || !Float.isFinite(factor) || factor <= 0) return;
            float target = Math.max(1, Math.min(8, zoom * factor));
            float ratio = target / zoom;
            x = newX - (oldX - x) * ratio;
            y = newY - (oldY - y) * ratio;
            zoom = target;
            applyMatrix();
        }

        private void applyMatrix() {
            if (photo == null) return;
            float s = base * zoom;
            float width = photo.getWidth() * s, height = photo.getHeight() * s;
            x = bound(x, width, getWidth());
            y = bound(y, height, getHeight());
            matrix.setScale(s, s);
            matrix.postTranslate(x, y);
            setImageMatrix(matrix);
        }

        private static float bound(float position, float content, int viewport) {
            return content <= viewport ? (viewport - content) / 2
                    : Math.max(viewport - content, Math.min(0, position));
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            scaleDetector.onTouchEvent(e);
            tapDetector.onTouchEvent(e);
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    active = e.getPointerId(0); lastX = e.getX(); lastY = e.getY();
                    break;
                case MotionEvent.ACTION_POINTER_DOWN:
                    active = -1;
                    break;
                case MotionEvent.ACTION_POINTER_UP: {
                    // The remaining pointer becomes active immediately. Rebase
                    // at its present coordinate before the very next movement.
                    int remaining = e.getActionIndex() == 0 ? 1 : 0;
                    if (e.getPointerCount() == 2) {
                        active = e.getPointerId(remaining);
                        lastX = e.getX(remaining); lastY = e.getY(remaining);
                    } else { active = -1; }
                    break;
                }
                case MotionEvent.ACTION_MOVE: {
                    int p = e.findPointerIndex(active);
                    if (p >= 0 && e.getPointerCount() == 1 && !scaleDetector.isInProgress()) {
                        float px = e.getX(p), py = e.getY(p);
                        x += px - lastX; y += py - lastY;
                        lastX = px; lastY = py;
                        applyMatrix();
                    }
                    break;
                }
                case MotionEvent.ACTION_UP:
                    performClick();
                    active = -1;
                    break;
                case MotionEvent.ACTION_CANCEL:
                    active = -1;
                    break;
            }
            return true;
        }
        @Override public boolean performClick() { super.performClick(); return true; }
    }
}
