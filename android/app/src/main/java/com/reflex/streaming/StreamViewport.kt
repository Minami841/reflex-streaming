package com.reflex.streaming

import android.content.Context
import android.graphics.PointF
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.FrameLayout
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import kotlin.math.hypot
import kotlin.math.roundToInt

internal class StreamViewport(context: Context, private val model: ReflexViewModel) : FrameLayout(context) {
    val renderer = SurfaceViewRenderer(context).apply {
        setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT)
    }

    private var videoWidth = 0
    private var videoHeight = 0
    private var zoom = 1f
    private var panX = 0f
    private var panY = 0f
    private var previousPinch: Pinch? = null
    private var multiTouch = false
    private var pointerDown = false
    private var touchStart: PointF? = null
    private var lastRemotePoint: PointF? = null
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val hold = Runnable { touchStart?.let(::pressPointer) }

    init {
        addView(renderer)
    }

    fun setVideoSize(width: Int, height: Int) {
        if (videoWidth == width && videoHeight == height) return
        videoWidth = width
        videoHeight = height
        requestLayout()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val viewportWidth = MeasureSpec.getSize(widthMeasureSpec)
        val viewportHeight = MeasureSpec.getSize(heightMeasureSpec)
        setMeasuredDimension(viewportWidth, viewportHeight)
        val fit = if (videoWidth > 0 && videoHeight > 0) {
            minOf(viewportWidth.toFloat() / videoWidth, viewportHeight.toFloat() / videoHeight)
        } else 0f
        renderer.measure(
            MeasureSpec.makeMeasureSpec((videoWidth * fit).roundToInt().coerceAtLeast(1), MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec((videoHeight * fit).roundToInt().coerceAtLeast(1), MeasureSpec.EXACTLY)
        )
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val videoLeft = (width - renderer.measuredWidth) / 2
        val videoTop = (height - renderer.measuredHeight) / 2
        renderer.layout(videoLeft, videoTop, videoLeft + renderer.measuredWidth, videoTop + renderer.measuredHeight)
        placeVideo()
    }

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean = true

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                stopGesture()
                touchStart = PointF(event.x, event.y)
                postDelayed(hold, ViewConfiguration.getLongPressTimeout().toLong())
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                removeCallbacks(hold)
                releasePointer()
                multiTouch = true
                previousPinch = pinch(event)
            }
            MotionEvent.ACTION_MOVE -> {
                if (multiTouch) {
                    updatePinch(pinch(event))
                } else {
                    val start = touchStart ?: return true
                    if (!pointerDown && hypot(event.x - start.x, event.y - start.y) > touchSlop) {
                        removeCallbacks(hold)
                        pressPointer(start)
                    }
                    if (pointerDown) remotePoint(event.x, event.y, clamp = true)?.let { point ->
                        lastRemotePoint = point
                        model.sendAbsolutePointerMotion(point.x, point.y)
                    }
                }
            }
            MotionEvent.ACTION_POINTER_UP -> previousPinch = pinch(event, event.actionIndex)
            MotionEvent.ACTION_UP -> {
                removeCallbacks(hold)
                if (!multiTouch) {
                    if (!pointerDown) touchStart?.let(::pressPointer)
                    if (pointerDown) lastRemotePoint = remotePoint(event.x, event.y, clamp = true)
                }
                stopGesture()
            }
            MotionEvent.ACTION_CANCEL -> stopGesture()
        }
        return true
    }

    override fun onDetachedFromWindow() {
        stopGesture()
        super.onDetachedFromWindow()
    }

    private fun updatePinch(current: Pinch?) {
        val previous = previousPinch
        previousPinch = current
        if (previous == null || current == null) return
        val oldZoom = zoom
        zoom = (zoom * current.span / previous.span).coerceIn(1f, 4f)
        val scale = zoom / oldZoom
        val centerX = (renderer.left + renderer.right) / 2f
        val centerY = (renderer.top + renderer.bottom) / 2f
        panX = current.x - centerX - (previous.x - centerX - panX) * scale
        panY = current.y - centerY - (previous.y - centerY - panY) * scale
        placeVideo()
    }

    private fun placeVideo() {
        val limitX = ((renderer.width * zoom - width) / 2f).coerceAtLeast(0f)
        val limitY = ((renderer.height * zoom - height) / 2f).coerceAtLeast(0f)
        panX = panX.coerceIn(-limitX, limitX)
        panY = panY.coerceIn(-limitY, limitY)
        renderer.scaleX = zoom
        renderer.scaleY = zoom
        renderer.translationX = panX
        renderer.translationY = panY
    }

    private fun remotePoint(x: Float, y: Float, clamp: Boolean): PointF? {
        val displayedWidth = renderer.width * zoom
        val displayedHeight = renderer.height * zoom
        if (videoWidth <= 0 || videoHeight <= 0 || displayedWidth <= 0f || displayedHeight <= 0f) return null
        val centerX = (renderer.left + renderer.right) / 2f + panX
        val centerY = (renderer.top + renderer.bottom) / 2f + panY
        val horizontal = (x - centerX) / displayedWidth + 0.5f
        val vertical = (y - centerY) / displayedHeight + 0.5f
        if (!clamp && (horizontal !in 0f..1f || vertical !in 0f..1f)) return null
        return PointF(horizontal.coerceIn(0f, 1f), vertical.coerceIn(0f, 1f))
    }

    private fun pressPointer(start: PointF) {
        if (pointerDown || multiTouch) return
        val point = remotePoint(start.x, start.y, clamp = false) ?: return
        pointerDown = true
        lastRemotePoint = point
        model.sendPointer("down", point.x, point.y)
    }

    private fun releasePointer() {
        if (pointerDown) lastRemotePoint?.let { point -> model.sendPointer("up", point.x, point.y) }
        pointerDown = false
        lastRemotePoint = null
    }

    private fun stopGesture() {
        removeCallbacks(hold)
        releasePointer()
        touchStart = null
        previousPinch = null
        multiTouch = false
    }

    private fun pinch(event: MotionEvent, skip: Int = -1): Pinch? {
        val count = event.pointerCount - if (skip >= 0) 1 else 0
        if (count < 2) return null
        val first = if (skip == 0) 1 else 0
        val second = if (skip in 0..1) 2 else 1
        val x1 = event.getX(first)
        val x2 = event.getX(second)
        val y1 = event.getY(first)
        val y2 = event.getY(second)
        return Pinch((x1 + x2) / 2f, (y1 + y2) / 2f, hypot(x2 - x1, y2 - y1).coerceAtLeast(1f))
    }

    private data class Pinch(val x: Float, val y: Float, val span: Float)
}
