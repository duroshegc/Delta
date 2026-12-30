import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../profile_models.dart';
import '../profile_provider.dart';
import '../../../shared/widgets/network_photo.dart';

class PhotoGrid extends ConsumerStatefulWidget {
  const PhotoGrid({super.key});

  @override
  ConsumerState<PhotoGrid> createState() => _PhotoGridState();
}

class _PhotoGridState extends ConsumerState<PhotoGrid> {
  final _picker = ImagePicker();
  bool _uploading = false;

  Future<void> _addPhoto() async {
    try {
      // Larger than what is kept, but much smaller than what a phone takes.
      final picked = await _picker.pickImage(
        source: ImageSource.gallery,
        imageQuality: 85,
        maxWidth: 2048,
        maxHeight: 2048,
      );
      if (picked == null) return;
      setState(() => _uploading = true);
      final bytes = await picked.readAsBytes();
      await ref.read(profileProvider.notifier).uploadPhoto(
            bytes: bytes,
            fileName: picked.name.isEmpty ? 'profile_${DateTime.now().millisecondsSinceEpoch}.jpg' : picked.name,
          );
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not upload photo'))),
      );
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _removePhoto(String id) async {
    try {
      await ref.read(profileProvider.notifier).removePhoto(id);
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not remove photo'))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final photos = ref.watch(profileProvider).profile?.photos ?? const [];
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      itemCount: 6,
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 3,
        mainAxisSpacing: 10,
        crossAxisSpacing: 10,
        childAspectRatio: 0.78,
      ),
      itemBuilder: (context, index) {
        if (index < photos.length) {
          final photo = photos[index];
          return Stack(
            fit: StackFit.expand,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.md),
                child: NetworkPhoto(photo.url),
              ),
              if (photo.review != PhotoReview.approved)
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: Container(
                    padding: const EdgeInsets.symmetric(vertical: 5),
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(
                      color: Color(0xB8241019),
                      borderRadius: BorderRadius.vertical(bottom: Radius.circular(AppRadius.md)),
                    ),
                    child: Text(
                      photo.review == PhotoReview.waiting ? 'In review' : 'Not accepted',
                      style: AppTypography.caption.copyWith(color: AppColors.white),
                    ),
                  ),
                ),
              Positioned(
                top: 6,
                right: 6,
                child: GestureDetector(
                  onTap: () => _removePhoto(photo.id),
                  child: Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(
                      color: Color(0xB8241019),
                      shape: BoxShape.circle,
                    ),
                    alignment: Alignment.center,
                    child: const Icon(Icons.close, color: AppColors.white, size: 14),
                  ),
                ),
              ),
            ],
          );
        }

        final isNext = index == photos.length;
        return GestureDetector(
          onTap: _uploading ? null : _addPhoto,
          child: Container(
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadius.md),
              border: Border.all(
                color: isNext ? AppColors.primary : AppColors.surface3,
              ),
            ),
            alignment: Alignment.center,
            child: _uploading && isNext
                ? SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.primary),
                  )
                : Icon(
                    Icons.add_rounded,
                    color: isNext ? AppColors.primaryAccent : AppColors.textMuted,
                    size: 28,
                  ),
          ),
        );
      },
    );
  }
}
