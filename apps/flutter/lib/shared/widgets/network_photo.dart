import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';

/// Fetches photos before they are needed, so stepping to one shows it at once.
void preloadPhotos(BuildContext context, Iterable<String> urls) {
  for (final url in urls) {
    // A photo that fails here is tried again when it is shown.
    precacheImage(NetworkImage(url), context, onError: (_, _) {});
  }
}

/// A cover-fitted remote photo with a visible state while it loads and when it
/// cannot be loaded.
///
/// When [url] changes, the photo already on screen stays until the next one is
/// ready.
class NetworkPhoto extends StatefulWidget {
  const NetworkPhoto(this.url, {super.key, this.fallback});

  final String url;

  /// Shown while the first photo loads and when a photo cannot be loaded.
  final Widget? fallback;

  @override
  State<NetworkPhoto> createState() => _NetworkPhotoState();
}

class _NetworkPhotoState extends State<NetworkPhoto> {
  bool _hasPhoto = false;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: AppColors.surface2,
      child: Image.network(
        widget.url,
        fit: BoxFit.cover,
        width: double.infinity,
        height: double.infinity,
        gaplessPlayback: true,
        frameBuilder: (_, child, frame, wasSynchronous) {
          final waiting = frame == null && !wasSynchronous;
          final replacing = waiting && _hasPhoto;
          if (!waiting) _hasPhoto = true;
          if (wasSynchronous) return child;
          return Stack(
            fit: StackFit.expand,
            children: [
              if (waiting && !replacing) widget.fallback ?? const SizedBox.shrink(),
              AnimatedOpacity(
                opacity: waiting && !replacing ? 0 : 1,
                duration: const Duration(milliseconds: 200),
                child: child,
              ),
              if (replacing) const _SlowPhoto(),
            ],
          );
        },
        errorBuilder: (_, _, _) {
          _hasPhoto = false;
          return widget.fallback ??
              Center(
                child: Icon(Icons.broken_image_outlined, color: AppColors.textMuted, size: 32),
              );
        },
      ),
    );
  }
}

/// Says the next photo is on its way, but only if it takes a while.
class _SlowPhoto extends StatelessWidget {
  const _SlowPhoto();

  @override
  Widget build(BuildContext context) {
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 700),
      curve: const Interval(0.6, 1),
      builder: (_, opacity, child) => Opacity(opacity: opacity, child: child),
      child: const Center(
        child: SizedBox.square(
          dimension: 28,
          child: CircularProgressIndicator(strokeWidth: 3, color: AppColors.white),
        ),
      ),
    );
  }
}
