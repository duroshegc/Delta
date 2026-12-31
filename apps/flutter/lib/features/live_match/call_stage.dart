import 'dart:async';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../shared/languages.dart';
import '../../shared/widgets/avatar.dart';
import '../../shared/widgets/interest_picker.dart';
import '../discovery/discovery_provider.dart';
import '../profile/profile_models.dart';
import '../profile/shared_interests.dart';

/// Lays out a call: the video, and over it who you are talking to, the
/// smaller picture and the controls. Everything but the small picture fades away
/// after a moment, so the other person has the screen. A tap on the video brings
/// it back. The small picture can be dragged to any corner, or swiped off the side.
class CallStage extends StatefulWidget {
  const CallStage({
    super.key,
    required this.video,
    required this.canHide,
    this.bare = false,
    this.onShrink,
    this.person,
    this.inset,
    this.notice,
    required this.controls,
  });

  final Widget video;

  /// Only while there is something to look at.
  final bool canHide;

  /// Only the video, for a small window.
  final bool bare;
  /// Puts the call in a corner of the app. Null where it has to stay full.
  final VoidCallback? onShrink;
  final Widget? person;
  final Widget? inset;

  /// Between the video and the controls: adding them, or how that went.
  final Widget? notice;
  final Widget controls;

  static const hideAfter = Duration(seconds: 5);

  @override
  State<CallStage> createState() => _CallStageState();
}

class _CallStageState extends State<CallStage> {
  static const _fade = Duration(milliseconds: 250);

  bool _shown = true;
  Timer? _timer;

  /// Which corner the small picture is in, and how far a finger moved it.
  Alignment _corner = Alignment.topRight;
  Offset? _drag;

  /// Swiped off the side. A tab at the edge brings it back.
  bool _away = false;

  /// The small picture stays above the controls while they show.
  final _bottom = GlobalKey();
  double _bottomHeight = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _wait();
  }

  @override
  void didUpdateWidget(CallStage old) {
    super.didUpdateWidget(old);
    if (old.canHide == widget.canHide) return;
    if (!widget.canHide) _shown = true;
    _wait();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _wait() {
    _timer?.cancel();
    // With a screen reader there is no telling where the controls went.
    if (!_shown || !widget.canHide || MediaQuery.accessibleNavigationOf(context)) return;
    _timer = Timer(CallStage.hideAfter, () {
      if (!mounted) return;
      // Not from under an open menu, profile or question.
      if (ModalRoute.of(context)?.isCurrent ?? true) {
        setState(() => _shown = false);
      } else {
        _wait();
      }
    });
  }

  void _toggle() {
    if (!widget.canHide) return;
    setState(() => _shown = !_shown);
    _wait();
  }

  void _measure() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final height = _bottom.currentContext?.size?.height;
      if (mounted && height != null && height != _bottomHeight) {
        setState(() => _bottomHeight = height);
      }
    });
  }

  Widget _smallPicture(Widget inset) {
    const gap = AppSpacing.base;
    final Size(width: w, height: h) = CallInset.size;
    return LayoutBuilder(
      builder: (context, box) {
        final right = box.maxWidth - w - gap;
        final lowest = max(gap, box.maxHeight - h - gap);
        final bottom = max(gap, lowest - (_shown ? _bottomHeight + gap : 0));
        final onLeft = _corner.x < 0;
        final top = _corner.y < 0 ? gap : bottom;
        final home = Offset(_away ? (onLeft ? -w : box.maxWidth) : (onLeft ? gap : right), top);
        final at = home + (_drag ?? Offset.zero);
        return Stack(
          children: [
            AnimatedPositioned(
              duration: _drag == null ? _fade : Duration.zero,
              curve: Curves.easeOutCubic,
              left: at.dx,
              top: at.dy.clamp(gap, lowest),
              child: IgnorePointer(
                ignoring: _away,
                child: ExcludeSemantics(
                  excluding: _away,
                  child: GestureDetector(
                    onPanStart: (_) => setState(() => _drag = Offset.zero),
                    onPanUpdate: (move) =>
                        setState(() => _drag = (_drag ?? Offset.zero) + move.delta),
                    onPanCancel: () => setState(() => _drag = null),
                    onPanEnd: (end) => _drop(
                      home + (_drag ?? Offset.zero),
                      end.velocity.pixelsPerSecond,
                      right: right,
                      middle: lowest / 2,
                    ),
                    child: inset,
                  ),
                ),
              ),
            ),
            if (_away)
              Positioned(
                left: onLeft ? 0 : null,
                right: onLeft ? null : 0,
                top: top + (h - _EdgeTab.size.height) / 2,
                child: _EdgeTab(onLeft: onLeft, onOpen: () => setState(() => _away = false)),
              ),
          ],
        );
      },
    );
  }

  /// Let go at [at]: off the side it was swiped to, or in the nearest corner.
  void _drop(Offset at, Offset speed, {required double right, required double middle}) {
    final past = at.dx < 0 ? -at.dx : at.dx - right - AppSpacing.base;
    // Outwards from the side it is on. Across the screen it only changes corner.
    final flicked = speed.dx * _corner.x > 400 && speed.dx.abs() > speed.dy.abs();
    // A flick carries it further than the finger went.
    final to = at + speed * 0.15;
    setState(() {
      _drag = null;
      _away = flicked || past > CallInset.size.width / 4;
      _corner = _away
          ? Alignment(at.dx < right / 2 ? -1 : 1, _corner.y)
          : Alignment(to.dx < right / 2 ? -1 : 1, to.dy < middle ? -1 : 1);
    });
  }

  Widget _top() {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (widget.onShrink != null)
          Semantics(
            button: true,
            label: 'Make the call small',
            child: InkResponse(
              onTap: widget.onShrink,
              radius: 26,
              child: const SizedBox.square(
                dimension: 48,
                child: Icon(Icons.keyboard_arrow_down_rounded, size: 34, color: AppColors.white),
              ),
            ),
          ),
        if (widget.person != null) Expanded(child: widget.person!),
      ],
    );
  }

  Widget _fading(Widget child, {required Offset away}) {
    return IgnorePointer(
      ignoring: !_shown,
      child: ExcludeSemantics(
        excluding: !_shown,
        child: AnimatedSlide(
          offset: _shown ? Offset.zero : away,
          duration: _fade,
          curve: Curves.easeOut,
          child: AnimatedOpacity(opacity: _shown ? 1 : 0, duration: _fade, child: child),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (widget.bare) return SizedBox.expand(child: widget.video);
    _measure();
    // Who it is moves over for the small picture.
    final beside = widget.inset == null || _away || _corner.y > 0 ? 0.0 : CallInset.size.width + AppSpacing.md;
    return Stack(
      fit: StackFit.expand,
      children: [
        Semantics(
          button: !_shown,
          label: _shown ? null : 'Show call controls',
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: _toggle,
            child: widget.video,
          ),
        ),
        // Keeps white text readable over a bright room.
        IgnorePointer(
          child: AnimatedOpacity(
            opacity: _shown ? 1 : 0,
            duration: _fade,
            child: const DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  stops: [0, 0.24, 0.62, 1],
                  colors: [
                    Color(0xA6241019),
                    Color(0x00241019),
                    Color(0x00241019),
                    Color(0xD9241019),
                  ],
                ),
              ),
            ),
          ),
        ),
        // Any touch on the controls starts the wait again.
        Listener(
          behavior: HitTestBehavior.deferToChild,
          onPointerDown: (_) => _wait(),
          child: SafeArea(
            child: Stack(
              fit: StackFit.expand,
              children: [
                Padding(
                  padding: const EdgeInsets.all(AppSpacing.base),
                  child: Column(
                    children: [
                      if (widget.person != null || widget.onShrink != null)
                        AnimatedPadding(
                          duration: _fade,
                          padding: EdgeInsets.only(
                            left: _corner.x < 0 ? beside : 0,
                            right: _corner.x > 0 ? beside : 0,
                          ),
                          child: Align(
                            alignment: Alignment.topLeft,
                            heightFactor: 1,
                            child: _fading(_top(), away: const Offset(0, -0.2)),
                          ),
                        ),
                      const Spacer(),
                      _fading(
                        away: const Offset(0, 0.15),
                        Column(
                          key: _bottom,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (widget.notice != null) ...[
                              widget.notice!,
                              const SizedBox(height: AppSpacing.lg),
                            ],
                            widget.controls,
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                if (widget.inset != null) _smallPicture(widget.inset!),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// What is left of the small picture after swiping it away.
class _EdgeTab extends StatelessWidget {
  const _EdgeTab({required this.onLeft, required this.onOpen});

  static const size = Size(48, 72);

  final bool onLeft;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    const round = Radius.circular(AppRadius.md);
    return Semantics(
      button: true,
      label: 'Show the small picture',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onOpen,
        onHorizontalDragEnd: (_) => onOpen(),
        // Easier to hit than it looks.
        child: SizedBox.fromSize(
          size: size,
          child: Align(
            alignment: onLeft ? Alignment.centerLeft : Alignment.centerRight,
            child: Container(
              width: 28,
              decoration: BoxDecoration(
                color: const Color(0x99241019),
                borderRadius: onLeft
                    ? const BorderRadius.horizontal(right: round)
                    : const BorderRadius.horizontal(left: round),
              ),
              alignment: Alignment.center,
              child: Icon(
                onLeft ? Icons.chevron_right_rounded : Icons.chevron_left_rounded,
                color: AppColors.white,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Who you are talking to. Tapping it opens their whole profile.
class CallPerson extends ConsumerWidget {
  const CallPerson({super.key, required this.name, this.card, this.onOpen, this.menu});

  final String name;

  /// Null until it has loaded.
  final DiscoveryCard? card;
  final VoidCallback? onOpen;
  final Widget? menu;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final card = this.card;
    final shared = sharedInterests(ref, card?.interests ?? const []);
    final place = card?.place ?? '';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Flexible(
              child: Semantics(
                button: onOpen != null,
                hint: onOpen == null ? null : 'Opens their profile',
                child: InkWell(
                  onTap: onOpen,
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      DeltaAvatar(name: name, uri: card?.photos.firstOrNull?.url, size: 48),
                      const SizedBox(width: AppSpacing.md),
                      Flexible(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    card == null || card.age == 0 ? name : '$name, ${card.age}',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: AppTypography.h2.copyWith(color: AppColors.white),
                                  ),
                                ),
                                if (card?.verified ?? false) ...[
                                  const SizedBox(width: 6),
                                  const Icon(
                                    Icons.verified,
                                    size: 18,
                                    color: AppColors.white,
                                    semanticLabel: 'Verified',
                                  ),
                                ],
                              ],
                            ),
                            if (place.isNotEmpty)
                              Text(
                                place,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: AppTypography.body.copyWith(color: AppColors.white),
                              ),
                            if (card != null && !card.verified)
                              Text(
                                'Not verified yet',
                                style: AppTypography.caption.copyWith(color: AppColors.white),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            ?menu,
          ],
        ),
        if (card != null) ...[
          const SizedBox(height: AppSpacing.md),
          CallFacts(
            shared: shared,
            interests: card.interests,
            languages: card.languages,
            intent: card.intent,
          ),
        ],
      ],
    );
  }
}

/// A few things to talk about.
class CallFacts extends StatelessWidget {
  const CallFacts({
    super.key,
    this.shared = const [],
    this.interests = const [],
    this.languages = const [],
    this.intent,
    this.alignment = WrapAlignment.start,
  });

  final List<String> shared;
  final List<String> interests;
  final List<String> languages;
  final String? intent;
  final WrapAlignment alignment;

  @override
  Widget build(BuildContext context) {
    final topics = shared.isEmpty ? interests : shared;
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      alignment: alignment,
      children: [
        if (topics.isNotEmpty)
          _fact(
            shared.isEmpty ? interestIcon(topics.first) : Icons.favorite_rounded,
            '${shared.isEmpty ? 'Likes' : 'You both like'} ${joinNaturally(topics.take(2).toList())}',
          ),
        if (intentLabels[intent] case final label?) _fact(Icons.search_rounded, label),
        if (languages.isNotEmpty)
          _fact(
            Icons.translate_rounded,
            joinNaturally([for (final code in languages.take(2)) languageName(code)]),
          ),
      ],
    );
  }

  Widget _fact(IconData? icon, String text) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0x8C241019),
        borderRadius: BorderRadius.circular(AppRadius.full),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 15, color: AppColors.white),
            const SizedBox(width: 6),
          ],
          Flexible(
            child: Text(
              text,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.caption.copyWith(color: AppColors.white),
            ),
          ),
        ],
      ),
    );
  }
}

/// The smaller picture in the corner: yourself, or the other person once swapped.
class CallInset extends StatelessWidget {
  const CallInset({
    super.key,
    this.video,
    this.muted = false,
    this.offLabel = 'Your camera is off',
    this.swapLabel,
    this.onSwap,
  });

  static const size = Size(96, 136);

  /// Null while that camera is off.
  final Widget? video;

  /// Whether you are muted. Only for your own picture.
  final bool muted;
  final String offLabel;

  /// What a tap does, for screen readers.
  final String? swapLabel;
  final VoidCallback? onSwap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(AppRadius.lg);
    return Semantics(
      button: onSwap != null,
      label: onSwap == null ? null : swapLabel,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onSwap,
        child: _picture(radius),
      ),
    );
  }

  Widget _picture(BorderRadius radius) {
    return Container(
      width: size.width,
      height: size.height,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: const Color(0xFF3A2430), borderRadius: radius),
      foregroundDecoration: BoxDecoration(
        borderRadius: radius,
        border: Border.all(color: const Color(0x59FFFFFF)),
      ),
      child: Stack(
        fit: StackFit.expand,
        children: [
          video ??
              Icon(
                Icons.videocam_off_rounded,
                color: AppColors.white,
                semanticLabel: offLabel,
              ),
          // The controls that also say this may be hidden.
          if (muted)
            const Positioned(
              left: 8,
              bottom: 8,
              child: CircleAvatar(
                radius: 13,
                backgroundColor: AppColors.white,
                child: Icon(
                  Icons.mic_off_rounded,
                  size: 16,
                  color: AppColors.ink,
                  semanticLabel: 'You are muted',
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class CallControl {
  const CallControl({
    required this.icon,
    required this.label,
    required this.onTap,
    this.off = false,
    this.danger = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  /// Stands out: a microphone or camera that is off.
  final bool off;
  final bool danger;
}

/// The controls, each with its name, spread evenly along the bottom.
class CallControls extends StatelessWidget {
  const CallControls(this.controls, {super.key});

  final List<CallControl> controls;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [for (final control in controls) Expanded(child: _button(control))],
    );
  }

  Widget _button(CallControl control) {
    final enabled = control.onTap != null;
    final (fill, ink) = control.danger
        ? (AppColors.dangerFill, AppColors.white)
        : control.off
            ? (AppColors.white, AppColors.ink)
            : (const Color(0x40FFFFFF), AppColors.white);
    return Semantics(
      button: true,
      enabled: enabled,
      label: control.label,
      excludeSemantics: true,
      onTap: control.onTap,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 150),
        opacity: enabled ? 1 : 0.5,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Material(
              color: fill,
              shape: const CircleBorder(),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: control.onTap,
                child: SizedBox.square(
                  dimension: 56,
                  child: Icon(control.icon, size: 26, color: ink),
                ),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              control.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: AppTypography.caption.copyWith(color: AppColors.white),
            ),
          ],
        ),
      ),
    );
  }
}
